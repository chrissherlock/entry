# Cross-Module Authentication, Identity and Delegated Authorisation Architecture

- **Status:** Accepted — normative runtime contract (`ADR-0028` through `ADR-0032` and `ADR-0036`)
- **Version:** 1.0.0
- **Date:** 2027-01-01
- **Owner:** Entry platform security architecture
- **Tracks:** [#1104](https://github.com/chrissherlock/entry/issues/1104)
- **Related:** #1102 (initiating-principal provenance), #1103 (shared audit/provenance), #1041 (cross-module posting assurance), #1213 (ADR-0036 inter-module trust)
- **Builds on:** ADR-0005, ADR-0007, ADR-0010, ADR-0012, ADR-0014, ADR-0018, ADR-0028, ADR-0029, ADR-0030, ADR-0031, ADR-0032, ADR-0036; `docs/specs/trusted-module-posting-authority.md`; `docs/specs/cross-module-contract-conformance.md`; `devdocs/security/tenant-bound-principal-context.md`; `devdocs/architecture/signed-module-identity-context-contract.md`

> This document is the accepted normative contract for all supported Entry module-to-module and service-to-service interactions. Runtime enforcement primitives live in `packages/shared-identity/index.js`, `packages/shared-config/trusted-url.js`, and `src/models/shared/cross-module-security.js`.

## 1. Purpose

Entry is a multi-module ERP in which one module may request another module to perform an operation, publish an event for another module to consume, or deliver a durable business action after the original request has ended. The security model must ensure that the receiving module can independently establish:

1. which service is making the current request;
2. which human, integration or system principal initiated the business action;
3. what authority permits that service to act in the stated context;
4. which exact operation and resources the authority covers;
5. whether the receiving module itself permits the requested effect; and
6. what happened, with enough immutable evidence to reconstruct the decision.

The architecture prevents a registered or authenticated module from becoming a confused deputy, and prevents a user identity, module name, HMAC, network location or event namespace from being mistaken for complete authorisation.

## 2. Status, conformance and language

The key words **MUST**, **MUST NOT**, **REQUIRED**, **SHOULD**, **SHOULD NOT** and **MAY** are normative.

A cross-module interaction is conformant only when its caller and receiver satisfy this specification and the applicable versioned contract. A module is not conformant merely because it uses a shared helper, has a registry entry, or passes tests that inject a pre-authenticated request context. A module is not conformant merely because it invokes a shared authorization guard: it must own the final authorization decision and enforce it at its API boundary.

This specification defines security properties and logical contracts. It deliberately does not yet mandate a specific wire token format, cryptographic algorithm, policy database, grant storage schema or central policy service. Those choices are recorded in the proposed ADRs and must be accepted before implementation.

## 3. Architectural principles

1. **Authenticate the current caller.** A receiver MUST establish the identity of the service or principal that actually connected to it.
2. **Preserve the initiator.** The initiating principal MUST remain distinct from every service that subsequently acts or transports the request.
3. **Explicit delegation.** A service acting for another principal MUST present an explicit, verifiable grant covering the requested operation and scope.
4. **Receiver decides.** The receiving module MUST independently authorise the operation against its own resource ownership, business policy and current security state.
5. **Least authority.** Credentials and grants MUST be narrow, audience-bound, time-bounded where practical, revocable and non-escalating.
6. **One security contract across transports.** Synchronous calls, direct commands, outbox/inbox delivery, retries, replay, scheduled jobs and recovery MUST have equivalent identity and authority semantics.
7. **Fail closed.** Missing, malformed, ambiguous, expired, revoked, unverifiable or out-of-scope security context MUST deny the protected operation.
8. **Books remains authoritative.** A producer grant never gives a module general journal-creation or accounting-control authority.
9. **Auditable decisions.** Authentication, delegation and receiver decisions MUST link to the shared audit mechanism owned by #1103.
10. **No implicit trust.** Network reachability, module registration, a shared secret, a valid signature, a caller-supplied actor ID or a prior successful request MUST NOT imply permission.
11. **Owned business operations only.** A module MUST expose cross-module business capabilities through explicit, versioned contracts. A caller MUST NOT obtain authority to mutate another module's private records or invoke its internal persistence mechanisms merely because the caller is an authenticated Entry module.
12. **API boundary independent of deployment topology.** Every business-module-to-business-module query, command and event-ingestion interaction MUST cross the receiving module's published, versioned API endpoint, even when both modules run in one process. Direct service/router injection or invocation, imports of another module's private business implementation, and routine direct access to another module's database are prohibited. Same-process deployment is permitted; same-process cross-module invocation is not.

## 3.1 Module ownership, controlled cooperation and prohibition on direct cross-module writes

Entry modules cooperate through **explicit business capabilities**, not shared ownership of one another's internals. Authentication establishes which service is calling; it does not make that service generally trusted. Trust is not transitive: a module's authority to call one approved operation does not authorise it to call another operation, access another resource, or pass its authority onward.

The following requirements apply to all business modules and to shared platform services that expose protected capabilities:

1. **Private state ownership.** Each module owns the integrity, validation, lifecycle and persistence of its business records. Other modules MUST NOT write directly to its database, tables, files or private persistence APIs in normal runtime operation.
2. **Published business operations.** Cross-module state changes MUST be requested through a published, versioned business command or capability. The operation describes business intent (for example, receive a payment, register an asset or record an approved settlement), not low-level SQL, arbitrary field updates, table names or internal state transitions.
3. **Receiver-controlled processing.** The receiving module MUST authenticate the immediate caller, verify the initiating principal and any delegation, enforce the operation-specific grant and tenant/resource scope, validate current business preconditions and invariants, and perform its own state transition. A valid caller identity or producer credential alone is insufficient.
4. **Narrow delegated authority.** A producer may receive only the authority required for the named operation, resource class and scope. It MUST NOT be able to manufacture its own grants, widen scopes, impersonate a user, select arbitrary target tenants or turn a narrow business capability into general CRUD or database access.
5. **No authority by transport.** Direct HTTP, internal function calls, queues, outbox/inbox delivery, scheduled workers, retries, replay and recovery are transport/execution paths, not grants of business authority. They MUST preserve the same initiating-principal, delegation and receiver-enforcement semantics.
6. **Controlled exceptions only.** Direct data-level access MAY be used only for explicitly authorised infrastructure operations such as schema migration, backup/restore, tenant provisioning or disaster recovery where invoking business operations is inappropriate or impossible. Such paths MUST be separately scoped, unavailable to ordinary module runtime identities, protected by a maintenance/operational boundary, versioned, auditable, tested and documented with an owner and retirement/exit condition where temporary. An exception MUST NOT become a routine integration shortcut.
7. **Read access is also controlled.** A query or direct read can disclose protected information and MUST use a published query contract or an explicitly authorised data-access boundary. No module may bypass the owner's disclosure, tenant, ledger, entity or access-tier controls by reading another module's storage.
8. **Shared platform services are not universal bypasses.** A platform service may provide identity, policy, messaging, audit or configuration capabilities, but it MUST enforce its own service boundary and MUST NOT expose a generic mutation route that lets callers bypass the owning module's business rules.
9. **External systems are separate principals.** Banks, payroll providers, the ATO and other external systems are not trusted Entry modules. Their inbound data and callbacks MUST be authenticated and validated under explicit external-integration contracts; an external assertion cannot directly mutate module-owned state without receiver-side processing.

This rule does not mean every module must distrust every other module's identity. It means no module receives blanket authority from its membership in Entry. Modules trust verified identities and narrowly authorised contracts, while retaining independent ownership and enforcement of their own state.

### Example: Receivables-to-Books posting

An authorised AR clerk may perform the Receivables business action 'receive money' without receiving direct ledger permissions. Receivables validates the customer, invoice, amount, tenant and applicable AR rules, then invokes the specifically delegated Books posting capability. Books independently verifies the caller, initiating-principal provenance, delegation, ledger scope, idempotency and accounting controls before constructing and posting its own journal. Receivables cannot write Books journal rows, choose arbitrary debit/credit lines or bypass Books validation. The clerk's permission to receive money is not a general permission to operate the ledger.
### 3.2 Mandatory API transport boundary

A first-party module's deployment mode does not change its communication boundary. All synchronous module queries and commands MUST call the receiver's published HTTP API endpoint; asynchronous events MUST enter through the receiver's published ingestion endpoint. This applies to Books and every satellite module, including reconciliation reads and privileged platform-to-module operations.

A router or service object exposed from another module's app factory is not a public API. Importing another module's private service/model/repository, calling an exported `get*ContextForSlug()` or `get*ForSlug()` accessor, or using a Books model/database proxy from another module is not conformant. A same-process HTTP client is an acceptable transport adapter only if the request traverses the receiver's actual mounted endpoint and its authentication, capability, scope, validation and audit middleware.

A shared platform primitive may remain in-process only when it is genuinely neutral and does not exercise another module's business authority. Migration/provisioning/backup/restore/disaster-recovery database access is a separately authorised infrastructure operation with bounded scope and audit; it is not a routine module interaction and must not expose a general database handle to module runtime code.

Loans now calls Treasury's published daily-balances API with signed `loans:offset_balance:read` authority. Loans also reads Books ledger, account and journal details through published Books APIs. Satellite consumption of injected Books ledger, database, accounting-command and tax-model objects remains inventoried in catalogue §§11.24.18–11.24.21. Remediation owners include #1032, #1031, #1035, #1110, #1119 and #159, coordinated by #1104/#1109.

## 3.3 Module-owned authorization boundary

Each business module MUST implement and own its own server-side authorization decision boundary. The boundary is invoked by the module's API routes and receiving endpoints and is responsible for the final allow/deny decision for that module's operation. It MUST fail closed and MUST complete before persistence changes, accounting effects, event publication or other protected side effects.

At minimum, each module-owned decision MUST evaluate, as applicable: authenticated immediate caller and verified initiating principal; explicit bounded producer/delegation grant and recipient/action/expiry/revocation; canonical `module:resource:action` capability and effective `G_dep` prerequisite closure; identity-aware `G_sod` conflicts; tenant/book/ledger/legal-entity/resource ownership and access-tier constraints; module-specific domain roles, workflow state, approval separation and business invariants.

Shared authentication and trusted identity-context verification, canonical permission-node definitions and graph semantics, policy governance/version metadata and distribution, audit/provenance/correlation primitives, common denial schemas, test fixtures and cross-module conformance tests MAY be reused. A common library MUST NOT issue a final cross-module allow/deny decision that modules treat as authoritative. Central governance may author and distribute policy, but the receiving module makes its own decision.

This prevents both a universal shared authorization implementation and twelve divergent permission languages. Common semantics are governed through versioned contracts and conformance tests; module-owned implementations are tested independently, including proof that one module's allow decision cannot authorize another module's operation.

### Migration from the historical shared guard

`src/models/auth/capability-guard.js` and `requireCapability()` were delivered historically by #133 and are not the target architecture. Inventory all uses of the shared guard and legacy `requirePermission()`, migrate routes and receivers to module-owned boundaries, and remove the shared final-decision implementation only after the route/receiver inventory proves zero production callers and module conformance gates pass. Until then, contain known defects for remaining legacy callers, but do not expand shared-guard use. #1137 owns route inventory/adoption assurance; #1138 owns transitional blocking-SoD containment and retirement coordination; #1029–#1040 retain module-specific implementation ownership.

## 4. Existing Entry capabilities and design constraints

Entry already has bearer-token infrastructure. This architecture must assess and reuse or extend existing capabilities where appropriate; it does not assume bearer tokens must be introduced.

### 4.1 Scoped API service credentials (`ent_...`)

The current implementation in `src/models/auth/auth.js` provides opaque `ent_` bearer secrets, hashed persistence, explicit permission lists, optional ledger restrictions, revocation and issuer permission non-escalation. Expiry is optional at creation. The tenant/system slug in the token prefix selects the tenant authentication context; it is not a canonical identity for the calling module or service. The current token record has no required recipient/audience binding.

**Generic service-token boundary:** A generic token authenticates as `principalType: service_token`, with `id: null` and a credential `tokenId`; it does not resolve a durable service-account principal. [#639](https://github.com/chrissherlock/entry/issues/639) explicitly keeps generic service tokens out of Core until a durable service-account record, credential-to-principal binding, Core membership and receiver support are implemented and accepted. Do not treat `service_token` as `service_account` or as the canonical identity of a first-party module service.

**Integration-token boundary:** A credential linked to a managed integration resolves the tenant-local integration record and an `integration` principal. That is a distinct principal class and does not automatically identify a first-party Entry module service.

The existing `ent_` mechanism remains an authentication/credential capability to assess and potentially reuse (including its verifier and lifecycle controls); it is not, in its current generic form, sufficient as the cross-module service identity contract. Any reuse must first establish durable service identity binding, exact recipient/audience, expiry/revocation semantics and the approved #1104 delegation/receiver-authorisation contract. A valid token or its coarse permission list does not, by itself, prove that a producer may invoke a particular receiving module, event type, business operation or resource scope.

### 4.2 Signed shared identity context (`erp2.*`)

The current shared-identity implementation in `packages/shared-identity/index.js` issues HMAC-signed typed identity context containing tenant ERP identity, principal type and ID, token ID and time claims; it supports an optional exact audience and accounting-scope data. The receiver contract is documented in `devdocs/security/tenant-bound-principal-context.md` and `devdocs/architecture/signed-module-identity-context-contract.md`.

This is an identity/context assertion, not automatically a producer permission. Generic service tokens are not silently converted into typed human or integration principals. Audience, accounting scope, expiry and receiver verification must be checked on the actual path; the existence of helper functions does not prove universal adoption.

**Production secret provisioning (implemented #1132, aligned with ADR-0028):** `src/index.js` calls `assertProductionSecretProvisioning()` before opening Catalog. Production requires distinct high-entropy 32+ character `ENTRY_IDENTITY_SECRET` and `ENTRY_INTERNAL_DISPATCH_SECRET`; missing, short, source-known/deterministic or shared material fails startup. `resolveIdentitySigningSecret()` and `getDispatchSecret()` also reject weak/known/shared production material. Non-production/test deterministic/process fallbacks remain explicit and isolated from production. The alpha installer generates missing identity/dispatch secrets once into the private runtime environment file and preserves existing values without printing them. See [Configuration and Secret Management Architecture](configuration-and-secret-management-architecture.md) and [ADR-0042](../adr/0042-configuration-and-secret-management-architecture.md).

### 4.2.1 Interactive login and session authority — convergence requirement

The current main application has a concrete overlap between the active login/session path and an unused second session implementation in the shared identity package. This is an architectural defect to resolve, not a target state to preserve.

- The mounted §/auth/login§ controller calls the Catalog or tenant-local authentication service. §src/models/auth/auth.js§ validates the local user and creates a hashed opaque session in that database's §sessions§ table. The browser cookie is §entry_session§. Request middleware resolves and validates the session against the appropriate Catalog or tenant store, including expiry and disabled-user state.
- §src/app.js§ also opens §identity.db§ and creates §createSharedIdentity§ for signed §erp2§ context issuance/verification. The package initialises §shared_users§ and §shared_sessions§ and exports an alternative password/user/session API with the §erp_shared_session§ cookie. The inspected main-app login, cookie and middleware paths do not call that alternative §authenticate§ / §resolveSession§ API; repository search found its use in tests, not in the mounted login path.
- Therefore the active production login path is §entry_session§ plus Catalog/tenant-local session persistence. The shared package's §shared_sessions§ API is a second, currently unused implementation; it is not an active second login flow and must not be introduced as one.

**Normative target:** one canonical interactive identity/session service contract and one authoritative session lifecycle across Entry. Login, password/authenticator verification, session issuance, validation, expiry, revocation, logout, disablement, duty/context switching, tenant binding and current-principal resolution MUST be defined once. Catalog, tenant-local and satellite deployment modes may use storage adapters only where distinct ownership/trust boundaries require them; they MUST NOT implement divergent authentication/session semantics or create duplicate identities.

The current §entry_session§ behaviour is the production baseline until a reviewed migration decision is accepted. Do not switch to §erp_shared_session§ or maintain both as supported login cookies. Do not assume the existing §shared_users§ schema can replace tenant-local users: its global username uniqueness and simplified role/app-access fields do not demonstrate equivalence to tenant-scoped users, roles, duty/SoD, system access and ledger restrictions. The design must first specify canonical identity keys, tenant scoping, role and permission ownership, Catalog versus single-database resolution, session revocation and satellite validation.

**Storage topology decision:** use one central tenant-aware identity database for ERP human identities, tenant memberships and interactive sessions within each Entry deployment. Do not create separate ERP-tenant login/session stores. The schema must distinguish a stable global identity from tenant membership and tenant-local principal identity; username uniqueness must be scoped according to the chosen account model, not assumed globally unique. A user's roles and permissions do not travel with their global identity: each ERP's `erp.db` remains authoritative for ERP roles, module grants, active duty, SoD, app access and tenant-specific governance. The central identity store answers who the person is and which tenant memberships they may use; receivers still enforce tenant and resource authorisation.

Preserve Catalog Admin as a separate security realm in `catalog.db`, consistent with ADR-0005's platform/ERP administrative separation. Catalog Admin identity does not imply ERP membership or ERP authority. This is the one explicitly justified physical-store boundary in the current decision; it is not permission to retain independent per-ERP interactive session stores.

For standalone/single-ERP deployments, deploy the same central identity schema and API locally with that installation. For Catalog-managed multi-ERP deployments, one tenant-aware identity database serves the ERP tenants. Satellite modules use the canonical identity/session contract and tenant-bound context; they do not establish independent interactive identity stores.

The current `entry_session` path remains the migration baseline until a reviewed migration is accepted. Do not activate `erp_shared_session` as a parallel login path. The existing `shared_users` schema is not a drop-in replacement: its global username uniqueness and simplified role/app-access fields must be redesigned or retired. Backup/restore, tenant export/clone, tenant deletion, account disablement and session revocation must be designed with this central store; exports must not copy live sessions or confer source-tenant access. Define and test the maximum revocation propagation window. The identity database's availability and recovery become dependencies for ERP login/session services.

This decision clarifies ADR-0005 only for the placement of ERP human authentication identities and interactive sessions. Per-ERP `erp.db` continues to own ERP governance, roles/grants, duty/SoD and ERP audit governance; `catalog.db` continues to isolate Catalog Admin. Superseded tables, cookie names, APIs, migrations and tests require explicit retirement criteria.

### 4.3 First-party dispatch HMAC

The current module-dispatch proof in `packages/shared-config/trusted-url.js` binds a canonical module key, module GUID and idempotency key under a shared internal secret. The current proof does not cryptographically bind the initiating principal, recipient, event type, resource scope or payload. It is a producer-origin proof and is not a delegated-authority grant.

The existing trusted-posting specification also describes separate Books namespace, idempotency, payload and accounting validations. Those controls remain necessary; this architecture requires their security context to become a coherent receiver-verifiable contract.

### 4.3.1 Consolidation objective — one security architecture, not parallel mechanisms

The target is one canonical cross-module security architecture and one set of security semantics across Entry. Existing mechanisms are implementation assets to be assessed, not competing architectures that may independently define identity, authority or trust.

The architecture MUST converge the overlapping responsibilities currently spread across `ent_` credentials, `erp2` identity-context assertions, first-party dispatch HMACs, module-local permission checks and transport-specific proofs. For every responsibility, the design review MUST identify one canonical contract, one authoritative source of policy/state, and one receiver-enforced interpretation. Where multiple mechanisms currently implement the same responsibility, one MUST become canonical and the others MUST be adapted to it or retired through a controlled migration.

This does not require one physical token or one cryptographic primitive for every purpose. Authentication of the immediate caller, preservation of the initiating subject, delegation of authority, message integrity, replay protection and receiver-local business authorisation are distinct security responsibilities. They may use different low-level primitives only where the ADRs demonstrate that the separation is necessary and the primitives compose under the same canonical contract. No primitive may create a parallel or weaker authorisation path.

This consolidation rule is subject to the explicit scope boundaries in dependent issues. In particular, #1102 currently excludes replacing the existing module HMAC/producer-authentication mechanism. Until that issue's scope is explicitly reviewed and changed, #1104 MUST treat that HMAC as a mechanism to assess and integrate, not as an authorised removal target. The review may determine that it remains a distinct producer-origin proof, is strengthened while retaining its contract, or is superseded only through an explicitly coordinated decision. Similarly, #1103 requires a shared generic audit/provenance facility but preserves domain-specific operational records; those records must be adapted or linked, not indiscriminately deleted.

The design MUST NOT preserve duplicate mechanisms merely because they already exist or because different modules adopted them at different times. Any retained specialised mechanism must have a documented, bounded responsibility, a canonical adapter into the common contract, explicit ownership, equivalent enforcement and conformance tests. Any transitional dual-acceptance period must be observable, time-limited, have a removal owner/date and fail closed at expiry.

The consolidation review MUST produce a responsibility matrix covering: current mechanism; responsibility currently performed; canonical target responsibility; selected mechanism/owner; migration adapter; dependent paths; retirement condition; and verification evidence. It must identify and resolve semantic duplication, not just standardise field names.

### 4.4 Existing ERP identity and module governance

- ADR-0005 establishes immutable `erp_guid` and `module_guid`, per-ERP governance and separation of Catalog Admin, ERP Admin, Module Admin and Module Operator duties.
- ADR-0007 establishes canonical module identities and a single authoritative module registry. Security policy MUST use canonical module IDs, not display labels or aliases.
- ADR-0012 establishes per-module grants and SoD controls for human users. Cross-module service delegation is a distinct machine-to-machine authority domain and MUST NOT be inferred from a human's module role.
- ADR-0010 and ADR-0018 establish durable outbox/inbox delivery, idempotency, recovery and event lifecycle constraints. This specification adds security semantics to those transports; it does not replace their delivery guarantees.
- ADR-0014 establishes correlated request tracing. Correlation IDs are not authentication credentials or authority grants.

## 5. Canonical security vocabulary

The following identities MUST remain separate in data structures, APIs, policy decisions and audit records.

| Concept | Meaning | Example |
|---|---|---|
| Subject / initiating principal | The human, managed integration or system principal responsible for initiating the business intent. | Human user 42; integration 7; named system principal `system:treasury-settlement`. |
| Actor / current caller | The authenticated principal or service making this specific hop. | `entry.receivables` dispatcher instance. |
| Producer | The canonical module that owns and emits a business event or command. | `entry.receivables`. |
| Recipient | The exact module/service expected to receive and enforce the request. | `entry.books`. |
| Delegation grant | A governed authority record that permits a specified actor/producer to perform a constrained action for a subject or under a service-owned mandate. | Grant `grant-...` permitting AR receipt-post events to Books for an entity/ledger set. |
| Resource scope | The tenant, entity, ledger, business object or other resource on which the action is permitted. | ERP GUID + entity reference + ledger reference + invoice ID. |
| Receiver decision | The recipient's independent allow/deny result for the operation and resource. | Books permits this AR receipt event after all controls. |
| Execution authority | The internal capability that performs the receiver-owned operation. | Books' controlled ledger-event posting capability. |

### 5.1 Principal classes

The system MUST distinguish these principal and execution identities:

- **Human principal:** tenant-local human identity authenticated by Entry.
- **Integration principal:** tenant-local managed integration identity, with its own credential and configured capabilities.
- **Service-account principal:** durable tenant-scoped non-human initiating principal with `principalType: service_account` and an immutable tenant-local `principalId`, as defined by #639 and accepted under #637. Its credentials are separate from the principal. This principal type is not yet enabled by the current `erp2` receivers; it MUST remain unsupported/denied until the separately gated implementation and receiver support are complete.
- **Service principal:** the immediate caller identity for a first-party module or platform service, registered against canonical module/service identity and deployment instance where applicable. This identifies the current actor, not the tenant-owned initiating subject.

**System-owned work is an execution origin, not an excuse for an anonymous actor.** Tenant-owned autonomous business actions MUST use an explicitly registered durable non-human subject (the service-account contract when enabled); platform-owned operations MUST use a canonical platform service identity and record the governing schedule/policy. A separate typed `system` principal MUST NOT be introduced or assumed without an ADR defining how it differs from `service_account` and service identity. Generic null actors, arbitrary strings, dispatcher identities and token IDs MUST NOT stand in for an initiating principal.

A service principal is not a human or service-account principal. A dispatcher retrying a user's event does not become the initiator. Every operation records both the authenticated immediate actor and the original subject, even when the action is service-owned.

### 5.2 Multi-hop delegation

Each hop MUST authenticate its immediate caller. Where authority is delegated across multiple services, the context MUST preserve the original subject and the ordered or otherwise verifiable delegation chain. Each delegation MUST be no broader than the authority it receives. A downstream service MUST NOT treat the upstream service's identity as proof that the original subject authorised the action.

The design MAY use a token-exchange or attenuated-capability mechanism, but it MUST preserve verifiable linkage to the original subject and grant chain. The specific mechanism is an ADR decision.

## 6. Cross-module security request contract

Every protected cross-module operation MUST carry or resolve a versioned security context. The logical contract below is mandatory even if a selected wire representation groups or encodes fields differently.

| Field | Required | Semantics |
|---|---:|---|
| `contractVersion` | Yes | Version of the security envelope and its validation rules. Unknown mandatory versions fail closed. |
| `tenantErpGuid` | Yes | Canonical tenant ERP identity, independently checked by the receiver. |
| `subject` | Yes | Typed initiating principal: `principalType`, stable tenant-local `principalId`; system principal must use a registered stable identifier. |
| `actor` | Yes | Authenticated current caller: canonical service/module identity or typed principal for a direct user/integration call. |
| `producer` | Conditional | Canonical module owning the event/command; required for module-owned business events. |
| `recipient` / `audience` | Yes | Exact canonical recipient identity. Wildcards and ambiguous aliases are prohibited. |
| `action` | Yes | Canonical operation or event type, not a free-form display label. |
| `resourceScope` | Yes | Explicit tenant plus relevant entity, ledger, object and ownership references. Unneeded dimensions are explicitly marked not applicable by schema, not omitted ambiguously. |
| `grantRef` | Conditional | Immutable identifier/version of the authority grant supporting delegated or service-owned action. Required whenever a service acts under delegated authority. |
| `delegationChain` | Conditional | Verifiable chain of subject-to-actor delegations, with no authority amplification. |
| `issuedAt`, `expiresAt` | Yes | Time bounds for the protected assertion. Long-lived durable events require a distinct policy for event retention versus credential validity. |
| `initiatedAt` | Yes | Original business-action time, captured at the source and immutable across delivery, retry and replay. It is distinct from the assertion's `issuedAt` and the receiver's decision/posting time. |
| `sourceActionRef` | Yes | Stable reference to the originating business action. For autonomous work, identifies the governed system action/schedule invocation rather than inventing a human subject. |
| `sourceRecordRef` | Conditional | Canonical owner, record type and stable identifier for the source business record affected by or giving rise to the action. |
| `sourceAuditRef` | Conditional | Durable identifier of the source audit record when the source workflow records one. It is a business/audit reference, not a trace ID. |
| `sourceEventRef` | Conditional | Stable source event/outbox identity for durable asynchronous work; immutable across retries and distinct from receiver event and journal IDs. |
| `jti` / proof ID | Yes | Unique identifier for replay detection and security-event correlation. |
| `requestId`, `correlationId`, `causationId` | Yes where applicable | Request and causal lineage references. They support traversal but do not grant authority; durable business/audit references remain the primary joins. |
| `traceId` | Optional | Diagnostic observability only. It is not a durable audit join key and the audit trail MUST remain traversable when tracing is disabled, unavailable, pruned or loses events. |
| `idempotencyKey` | Required for durable/retryable commands/events | Stable business-delivery identity, immutable across retries. |
| `payloadDigest` | Required for payload-bearing messages | Digest over canonical, versioned payload bytes or canonical semantic representation. |
| `policyVersion` / decision reference | Where evaluated | Identifies the policy/grant version or decision evidence used; exact semantics are settled by ADR. |

The selected cryptographic protection MUST bind all security-critical fields, including subject, actor, producer, recipient, action, resource scope, grant/delegation references, validity, unique proof ID, idempotency identity and payload digest. The receiver MUST reject mismatches between protected claims and independently resolved transport, route, registry, tenant or message values.

No security-critical field may be trusted solely because it appears in an unsigned payload, caller-controlled header, query parameter, database row that the caller can mutate, or trace attribute.

## 7. Authentication contract

### 7.1 Service authentication

Every receiver MUST authenticate the immediate calling service using a credential or mutually authenticated channel selected by the approved ADR. The mechanism MUST:

- identify one canonical service identity and, where needed, a registered deployment instance;
- be bound to the intended recipient/audience;
- have a controlled issuer and credential lifecycle;
- support expiry, rotation and revocation/compromise response;
- prevent one module from asserting another module's identity;
- avoid shared credentials whose compromise silently grants impersonation of every producer, unless a formally accepted risk and compensating control is documented;
- protect credentials in transit and at rest and exclude secrets from logs/traces/errors;
- fail closed for unknown, disabled, expired, revoked or incorrectly addressed identities.

The current shared dispatch HMAC is not sufficient as the sole long-term service-authentication design without an explicit ADR accepting its trust boundary and specifying stronger isolation or compensating controls.

### 7.2 User and integration authentication

When the initiating action is user- or integration-originated, the originating module MUST derive the subject from a verified Entry authentication context. It MUST NOT accept an arbitrary user ID, username, role list or actor header as proof.

The existing `ent_` bearer credentials and session mechanisms remain eligible authentication inputs. Their authenticated principal, permissions and tenant binding must be resolved at the trust boundary. The credential itself must not be copied into durable outbox records or downstream audit events.

### 7.3 Identity-context assertions

A signed `erp2` context MAY be reused or extended if the ADR review confirms that its issuer, secret/key management, audience, expiry, revocation, subject, actor and scope semantics satisfy this specification. A valid identity assertion MUST NOT be treated as a grant to perform a business operation.

## 8. Delegated authority and producer grants

### 8.1 Grant model

A producer-to-capability grant MUST be explicit, governed and independently verifiable. At minimum it identifies:

- grant ID and immutable version;
- grant issuer/owner and approval authority;
- grantee service/module identity;
- recipient module/service;
- permitted canonical permission-node identifiers in `module:resource:action` form (including read/query operations) and event types; free-form or parallel permission names are not accepted as the canonical action vocabulary;
- tenant ERP scope;
- permitted entity, ledger and resource scope;
- whether the grant is service-owned or may act for specified subject classes;
- conditions and required subject permissions, if any;
- not-before, expiry and revocation state;
- whether further delegation is prohibited or permitted with attenuation;
- policy version and audit references.

A grant MUST be specific enough that a receiver can answer: “May this authenticated actor, for this subject, invoke this action on this resource at this time?”

Existing credential permission lists, integration capability tiers, module-registry membership, event-namespace ownership, dispatch HMAC proofs and signed identity-context claims are not, individually or collectively by implication, a producer-to-capability grant. They may establish caller authentication, identity, namespace ownership or coarse scope, but the receiver still requires an explicit grant/policy decision for the exact subject, actor, recipient, action and resource. Current implementation evidence and gaps are recorded in the cross-module interaction inventory and #1104 AC-04.

### 8.2 Grant issuance and governance

Grant creation, modification, approval and revocation MUST be restricted to an explicitly governed administrative capability. A producer MUST NOT create or broaden its own grant. An issuer MUST NOT delegate authority it does not possess. Self-approval and incompatible duties MUST be prevented or governed by the applicable SoD policy.

The authoritative registry/store and administrative workflow are intentionally left to the ADR decision. The grant lifecycle MUST be durable, versioned, auditable and queryable by receivers.

### 8.3 Attenuation and non-escalation

Delegation MUST be attenuating: a child grant cannot widen tenant, recipient, action, resource, condition, validity or subject scope beyond its parent. Unless an approved policy explicitly permits otherwise, first-party producer grants are non-delegable. A service cannot use its own broad permissions to manufacture user authority, and a user cannot confer system privileges that the user does not hold.

### 8.4 User-delegated versus service-owned work

The contract distinguishes:

- **User-delegated:** a human/integration initiates an action and an authorised module performs a constrained downstream operation on that subject's behalf. The original subject remains attributable.
- **Service-owned:** tenant-owned autonomous business work uses a registered tenant-scoped service-account subject under #639 once its receiver/runtime support is implemented; platform-owned work uses a canonical platform service identity. The immediate executing module/service actor remains separately identified. No human actor is invented.
- **Mixed workflow:** a human authorises a standing arrangement and a non-human principal later executes within it. The actual execution initiator (service-account subject for tenant-owned work, or canonical platform service identity for platform-owned work) is recorded separately; the original human authorisation/mandate is linked as causation/authority evidence, not falsely represented as a contemporaneous human action. A generic null/system actor is not permitted.

## 9. Receiving-module authorisation

Every receiving module MUST act as an independent Policy Enforcement Point (PEP), even if policy evaluation is shared.

Before any protected effect, the receiver MUST validate, in order:

1. request/envelope schema and supported contract version;
2. immediate caller authentication and exact recipient/audience;
3. tenant identity and canonical producer/actor registration/status;
4. integrity protection, time validity and replay/idempotency conditions;
5. subject identity and principal eligibility;
6. delegation grant existence, version, status, scope and non-escalation;
7. permitted action/event type and resource/entity/ledger ownership;
8. receiver-local permissions, domain rules, SoD and workflow state;
9. receiver-specific invariants and any final execution capability constraints.

The receiver MUST make the final allow/deny decision before side effects. A shared gateway, dispatcher, upstream module or policy decision service cannot bypass receiver enforcement. A receiver may delegate policy calculation to an approved shared Policy Decision Point (PDP), but it remains responsible for enforcing the result and binding it to the exact request.

### 9.1 Books-specific boundary

Books independently validates its own posting rules, producer namespace, ledger/entity ownership, control-account ownership, tax treatment, fiscal period, idempotency, journal balance and posting lifecycle. A valid producer grant authorises only the controlled event/command entry point. It MUST NOT confer general `journal.create`, journal amendment, reversal, approval, control override or arbitrary journal-line submission.

The initiating principal need not receive general journal-creation permission merely because an authorised module event results in a journal. Books records the initiating principal, producer and its own execution identity distinctly.

### 9.3 Canonical permission DAG integration

The canonical action-permission vocabulary MUST reuse Entry's Permission DAG. A permission's identity is its three-part `module:resource:action` key. Node metadata such as `kind`, `controlRole`, `uiSlots`, `backendOnly` and prerequisite declarations describes the node; it does not add parts to the key. API-only operations may use a backend-only node and do not need a UI slot.

- `G_dep` and `G_sod` operate over the same canonical permission-node set. For a human subject, the receiver MUST evaluate prerequisite closure in `G_dep` and the identity-aware conflict rules in `G_sod`; passing one does not imply passing the other.
- `access_tier` remains a separate data-visibility constraint. It is not a permission, grant, prerequisite or substitute for tenant/entity/ledger/resource scope.
- A machine producer grant references the same canonical action/operation node but remains a separate authority input. It MUST NOT manufacture a human permission, bypass the human subject's required permission/SoD checks, or become a role assignment.
- A user-delegated operation requires the approved producer grant and the initiating subject's applicable human permission/SoD authority. A service-owned operation requires a registered non-human subject and its own narrowly scoped grant; it does not borrow a human permission.
- Existing dot-style or otherwise non-canonical permission strings may remain in source only as migration inputs until explicitly mapped. They MUST NOT be treated as the target cross-module permission identifier. New route permissions and grant references MUST use the canonical three-part node model; do not create a parallel permission vocabulary.

### 9.2 Denials

Security denials MUST fail closed and return a stable, non-sensitive error category. Error details MUST NOT disclose secrets, policy internals or unrelated tenant/resource existence. Denial reason codes SHOULD distinguish unauthenticated caller, invalid context, wrong recipient, invalid subject, missing/insufficient grant, scope mismatch, revoked/expired authority, replay, and receiver business-rule denial. Denials MUST be auditable.

## 10. Policy governance and enforcement topology

The architecture requires a single coherent policy model and canonical vocabulary, not necessarily one central runtime process.

- Policy definitions, grant lifecycle, canonical action identifiers and governance rules MUST have authoritative ownership and versioning.
- Every receiving module MUST enforce the policy relevant to its own operations.
- The ADRs must decide whether policy evaluation is centralised, distributed, or hybrid; how local caches are invalidated; and how policy-service outage/staleness behaves.
- A receiver MUST NOT allow based on stale or unavailable policy evidence unless a narrowly bounded, explicitly approved policy defines a safe offline mode.
- Security-sensitive changes to grants/policies MUST be audited and subject to SoD/approval controls.
- Module-local business rules remain owned by the receiving module; central policy does not replace resource ownership or domain validation.

## 11. Direct, asynchronous and scheduled execution

All transports use the same logical security contract.

### 11.1 Synchronous direct call

The caller authenticates to the receiver and presents a context bound to that receiver, operation and resource. The receiver performs the complete decision before side effects.

### 11.2 Transactional outbox/inbox

The originating business transaction MUST atomically persist the domain change and immutable security/provenance context with the outbox event. The durable event MUST NOT persist a reusable bearer secret or private signing key.

The dispatcher authenticates as itself. It does not replace the original subject or gain broader authority by retrying. The receiving module verifies the original protected context, the producer's current grant/authority and the event integrity before processing.

### 11.3 Retry, replay and correction

- Retries preserve original subject, producer, action, scope, grant reference, payload digest and idempotency key.
- A retry MUST NOT mint a new initiating identity or silently widen authority.
- A replay MUST re-check current receiver security policy and grant/revocation rules before applying the effect.
- A changed business payload requires a new linked correction event, not mutation of the original immutable event.
- A revocation policy MUST define the treatment of queued but unprocessed events. Proposed baseline: revocation prevents new authorisations immediately; queued events are re-evaluated at processing and are denied unless the grant's explicit, auditable transition policy permits completion of previously authorised work.
- A committed business effect is not undone merely because the grant is later revoked; reversal/correction follows the receiver's separately authorised business workflow.

### 11.4 Scheduled/system work

Scheduled and autonomous actions use an explicit non-human initiating subject and service-owned grant. Tenant-owned business work uses the tenant-scoped service_account principal defined by #639 once its receiver/runtime support is implemented; platform-owned work uses a canonical platform service identity. The executing module/service actor remains distinct from the subject. The schedule/job identity, triggering policy, target scope and execution service are recorded. The current dispatcher or machine account is not misrepresented as a human initiator, and no generic null/system actor is permitted. A separate typed system principal requires an explicit ADR decision.

## 12. Integrity, replay and cryptographic protection

The approved mechanism MUST provide authenticity and integrity for the complete security-critical context and payload. The design MUST explicitly address canonical serialization, algorithm agility, key identifiers, key rotation overlap, revocation, audience binding, clock skew, expiry, nonce/JTI storage or replay window, idempotency, payload digest, secret isolation and compromise recovery.

The current dispatch HMAC input is insufficient as a complete protected envelope because it omits subject, recipient, action, resource scope and payload digest. Existing Books payload-hash/idempotency checks remain valuable independent controls but do not replace cryptographic binding of the complete context.

No algorithm or token format is mandated here. ADRs must select the mechanism based on Entry's deployment topology, operational constraints and threat model. Cryptographic validity proves only the claims bound by the key and construction; it never substitutes for a grant or receiver authorisation decision.

## 13. Shared audit and provenance

Every security-sensitive interaction MUST produce or link audit evidence through the common audit/provenance contract, adapters and traversal capability owned by #1103. **This means one logical, queryable cross-module history—not one physical audit database or universal write store.** Module/domain-owned audit records remain authoritative for their own decisions and state transitions; the common contract links them without taking ownership of their business records.

The audit event and linked records must distinguish at least:

- subject/initiating principal and principal type;
- immediate actor/caller and canonical service identity;
- producer and recipient;
- action/event type and resource scope;
- grant ID/version and relevant policy/decision reference;
- authentication result and receiver authorisation result;
- original `initiatedAt` time, distinct from assertion issuance and receiver decision time;
- stable source-action, source-record and source-audit references where applicable;
- source outbox/event identity, receiving event/receipt identity and resulting journal identity where applicable;
- durable local audit-record identifiers plus request/correlation/causation/idempotency/proof identifiers;
- decision timestamp and contract version;
- outcome, stable denial reason or resulting business event/journal reference.

Cross-store traversal MUST use durable business and audit identifiers (for example source outbox row ID, receiver inbox/event ID, Books ledger-event ID, journal-entry ID and local audit-record IDs). Request/correlation/causation references supplement that lineage. Diagnostic trace IDs MUST NOT be the sole join mechanism: traversal must continue to work when tracing is disabled, unavailable, pruned or loses queued events.

Audit records MUST NOT contain bearer secrets, private keys, raw authentication headers or sensitive token contents. Successful and denied decisions, grant lifecycle changes, replay/recovery attempts and security-relevant corrections must be attributable and queryable.

## 14. Failure modes and operational controls

| Condition | Required behaviour |
|---|---|
| Unknown/disabled caller or recipient | Deny; do not fall back to generic trusted module. |
| Missing/invalid/expired/revoked credential | Deny protected operation. |
| Wrong audience or canonical module identity mismatch | Deny. |
| Missing/forged subject or unsupported principal type | Deny. |
| Missing, expired, revoked or out-of-scope grant | Deny. |
| Tenant/entity/ledger/resource mismatch | Deny. |
| Payload or protected-context digest mismatch | Deny and record security event. |
| Duplicate identical idempotent event | Return the original safe result without repeating the business effect. |
| Same idempotency key with different content/context | Reject as conflict/tampering; do not mutate original event. |
| Policy authority unavailable or stale beyond approved bound | Deny unless an explicit safe offline rule is approved. |
| Audit facility unavailable | Apply an explicit security policy; security-sensitive grant changes and high-risk operations must not silently proceed without required audit evidence. |
| Credential/key compromise | Revoke/rotate, contain affected service identity, review outstanding grants/events and preserve forensic evidence. |

## 15. Migration and adoption

Implementation must be incremental but must not create permanent parallel security semantics.

1. Complete AC-01 inventory for all module and service interactions.
2. Map every existing credential, context, HMAC, route middleware, grant and receiver check to this contract.
3. Identify and classify all current exceptions, including Stock/Payroll hybrid delivery, direct Books commands, Leasing operational acknowledgements, scheduled jobs and recovery paths.
4. Introduce versioned contract and conformance tests before enabling enforcement on a producer/receiver pair.
5. Migrate each path to the common contract; dual acceptance, if required for a bounded migration, must be explicitly time-limited, observable and fail closed after its deadline.
6. Remove obsolete proof paths and shared secrets only after all dependent producers/receivers are migrated and verified.
7. No module is marked conformant until its own positive and negative end-to-end tests pass.

No permanent hybrid path is an accepted target state. Transport-specific adapters may exist, but they must translate into and enforce the same security contract.

## 16. Conformance test requirements

The shared contract suite and module-specific integration suites MUST cover:

- valid human-, integration- and system-initiated calls;
- authenticated service with no grant;
- valid service with wrong recipient/audience;
- wrong tenant, entity, ledger or resource;
- unsupported/forged principal and actor substitution;
- missing, expired, revoked, overbroad or non-attenuated grants;
- producer/event namespace mismatch;
- producer module-GUID tampering and independent binding of the claimed producer GUID to trusted tenant/module registration in deployment modes that require registered module identities;
- changed action, scope, payload or idempotency context, including explicit tests proving which fields are and are not protected by each retained cryptographic proof;
- replay and duplicate delivery;
- retry by a different dispatcher without identity drift;
- queued event processed after grant revocation;
- disabled module/service, key rotation and compromised credential response;
- cryptographic key-domain separation between identity assertions, producer-origin proofs and protected security envelopes; reject production startup when required secrets are absent or unsafe fallback keys would be used;
- principal disablement, session revocation and token revocation after issuance, including the defined maximum stale-authority window;
- missing or wrong recipient audience for every receiver path that requires recipient binding, distinguishing identity-only assertions from operation-authority grants;
- policy-service outage, stale cache and fail-closed behaviour;
- audit trace completeness for allow, deny, retry, replay, correction and recovery;
- direct versus outbox path equivalence;
- Books accounting controls remain independently enforced.

Tests must exercise real authentication and receiver enforcement. Tests that inject `requireAuth`, a trusted identity context or a producer proof may be useful unit tests but cannot alone establish end-to-end conformance.

## 17. Decision register and unresolved ADR choices

The following decisions are intentionally not final in this Proposed specification:

| Decision | Required ADR | Questions to resolve |
|---|---|---|
| Service authentication and credential lifecycle | ADR-0028 | Reuse/extend `ent_` service credentials, `erp2`, mTLS or a combination? Per-service keys? Audience and rotation model? |
| Delegation and producer grants | ADR-0029 | Grant authority, schema, issuer/approver, subject constraints, attenuation, revocation and storage. |
| Policy governance and receiver enforcement | ADR-0030 | PDP/PEP topology, policy ownership, cache/offline semantics, module-local rule composition and denial model. |
| Protected envelope and transport convergence | ADR-0031 | Canonical encoding, signature/token mechanism, payload binding, JTI/replay, direct/outbox parity, queued-event revocation semantics. |

These ADRs are Proposed architecture decisions. The project owner/security review must accept, amend or supersede them before implementation.

## 18. Related source and specification references

- `src/models/auth/auth.js` and `src/app.js` — existing API bearer-token and request authentication.
- `packages/shared-identity/index.js` — existing signed typed identity-context mechanism.
- `packages/shared-config/trusted-url.js` — current first-party module-dispatch HMAC.
- `src/models/shared/module-registry.js` and `src/models/shared/cross-module-contracts.js` — canonical module and interaction registries.
- `packages/shared-outbox/index.js` — shared durable delivery adapter.
- `docs/specs/trusted-module-posting-authority.md` — current Books trusted producer boundary.
- `docs/specs/cross-module-contract-conformance.md` — current cross-module event conformance.
- `docs/security/cross-module-security-interaction-inventory.md` — first-pass source inventory and threat scenarios.
- ADR-0005, ADR-0007, ADR-0010, ADR-0012, ADR-0014, ADR-0018 — established identity, module, RBAC/SoD, tracing and outbox architecture.

## 19. Change control

Any change to canonical principal types, delegation semantics, grant scope, receiver decision responsibilities, cryptographic binding, revocation semantics or transport equivalence requires an ADR review and a versioned specification update. Implementation must not silently diverge from this contract. Security exceptions require a named owner, explicit risk acceptance, compensating controls, expiry and audit evidence.


## 20. Business interaction catalogue boundary

The proposed [Cross-Module Business Interaction Catalogue](cross-module-interaction-catalogue.md), tracked by [#1109](https://github.com/chrissherlock/entry/issues/1109), is the business-facing inventory of interactions protected by this security architecture. It distinguishes business events, commands, queries, acknowledgements/results and transport/security envelopes, and records producer/receiver ownership and business meaning.

This security specification continues to own authentication, initiating-principal identity, delegation, producer authority and receiving-module enforcement. Catalogue entries must reference those security requirements rather than define a competing security model. The catalogue is not yet complete; #1109 owns its full source-backed inventory and reconciliation.


## 21. External integration and outbound webhook destination trust

Entry's generic external integration platform is an implemented capability: managed integration identities (`int:<slug>`), scoped canonical accounting commands, external-reference reconciliation, and HMAC-signed transactional webhook subscriptions are present. The sample POS integration test exercises a real external-app HTTP workflow. This does not establish that any named bank, ATO, payroll provider or payment provider is connected.

The outbound webhook path crosses Entry's trust boundary. Current source review found that:
- `src/models/integrations/outbox.js::createSubscription` validates a target URL using an HTTP(S)-prefix check; no normative host/IP allowlist, private/reserved-address policy or DNS validation is present in the inspected function.
- `dispatchPendingDeliveries()` fetches the persisted target URL. The inspected implementation does not explicitly define redirect-hop validation, DNS rebinding protection, connection pinning or network-level egress restrictions.
- The signed event envelope includes ledger identity, correlation, occurrence time and business payload; destination misconfiguration can disclose sensitive financial/business event data.
- Subscription create/rotate audit attribution is incomplete in the current integrations router/model; #1103 owns the shared audit/provenance requirement.

**Normative requirements for the accepted architecture:** webhook destinations must be validated at configuration and delivery time against an approved egress policy; hostname resolution, address class, redirect, TLS/protocol, proxy and DNS-change semantics must be explicit; prohibited or unresolved destinations fail closed without marking delivery successful; signed payloads are sent only to the approved recipient boundary; and the policy must be testable in supported deployment modes.

**Accepted policy (#1122, 2027-01-02):** Webhook destinations require HTTPS and public IPv4/IPv6 addresses. Loopback, private, link-local, metadata, reserved and IPv4-mapped prohibited ranges fail closed. Hostnames are resolved at creation and every dispatch, production transport pins the validated address with strict TLS verification, and redirects are never followed. A narrow explicit loopback exception exists for local development only. Optional host allowlists further restrict destinations. Prohibited destinations and redirects become permanent dead-letter failures. ADR 0031 records this decision and the implementation evidence.

### Route-level authorisation adoption (#1137, 2027-01-02)

All 11 satellite module routers now invoke module-owned route-authority policies before route handlers. Every `/api/v1` route maps to a canonical Permission DAG capability node or an explicit documented exception. The Books core route families retain mapped action permissions and machine-producer boundaries. The complete matrix and drift test are in `docs/security/route-authorisation-matrix.md` and `test/contracts/security/module-route-authority-coverage.test.js`.

### Messaging transport security boundary (ADR-0040)

Broker-independent messaging contracts and conditional broker decisions are recorded in [Cross-Module Messaging Architecture](cross-module-messaging-architecture.md) and [ADR-0040](../adr/0040-broker-independent-messaging-architecture.md). Transport never grants authority. Closed security and provenance contracts continue to apply for every transport.

### Business action lineage and report security (#1127, 2027-01-02)

Durable Business Action IDs and the read-only action-report engine are defined in [Business Action Lineage and Reporting](business-action-lineage-and-reporting.md) and [ADR-0041](../adr/0041-business-action-lineage-registry-and-report.md). Report access requires action-report permission. Every evidence pointer is filtered independently by module read capability and access tier without granting authority.
