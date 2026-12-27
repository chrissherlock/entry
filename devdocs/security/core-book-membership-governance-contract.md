# Core book-membership governance contract

**Status:** Policy/design contract for #641; typed persistence schema and alpha migration implemented under #956; bounded internal trusted provisioning implemented under #957; read-only exact-book lookup implemented under #958. #955 AC-04 provides integrated legacy/principal-class/tenant-isolation/revocation assurance. Invitation/approval/activation and governed lifecycle execution remain unimplemented.  
**Owner:** [#641 — Define governed Core book-membership provisioning, change and revocation](https://github.com/chrissherlock/entry/issues/641), under [#637](https://github.com/chrissherlock/entry/issues/637).  
**Consumers:** [#638](https://github.com/chrissherlock/entry/issues/638) typed principal contract; [#639](https://github.com/chrissherlock/entry/issues/639) service-account contract; [#636](https://github.com/chrissherlock/entry/issues/636) Core-book authority; [#635](https://github.com/chrissherlock/entry/issues/635) route enforcement.

## 1. Purpose and non-negotiable boundary

A Core book membership is an explicit, tenant-local grant of a typed principal's authority in one exact Core book. It is separate from authentication, tenant identity, Books ledger access, party identity and cross-book disclosure.

The authoritative principal is the canonical typed identity defined by #638 and extended for the durable service-account type by #639:

`{ tenantErpGuid, principalType, principalId }`

| Field | Canonical source and meaning | Rejected substitutes |
|---|---|---|
| `tenantErpGuid` | Canonical immutable ERP tenant UUID resolved by trusted server-side tenant context and independently checked against the tenant that owns the target Core book. | Tenant slug, system name, database filename, request body/header value, token issuer metadata not independently verified, Books ledger ID. |
| `principalType` | Closed typed discriminator: `human`, `integration` or `service_account`. The type must be supported by the receiving authentication path and resolved principal registry. | Free-form role/type, inferred type from token prefix, generic service token, caller-selected type. |
| `principalId` | Stable tenant-local record ID for that principal class: authenticated human user row, managed integration record, or immutable service-account record. It is not a credential identifier. | Username, email, display name, API credential/token ID or hash, token prefix/name, external actor string, creator/owner metadata. |

For human and integration principals, #638/#643 establish the current trusted envelope and stable tenant-local record ID. #639 defines the immutable service-account record ID and credential separation. **Current shared-token receivers support human and integration only; this contract does not enable `service_account` at a receiver.** Service-account membership remains unavailable until the separately scoped #639 implementation and receiver support are accepted and verified.

The membership subject is the tuple **(exact Core book ID, tenantErpGuid, principalType, principalId)**. The server resolves the book and principal independently, verifies that the book belongs to the same tenant GUID, and verifies that the principal is an active, supported principal in that tenant. The tuple is never reconstructed from descriptive claims or client-provided actor values. Authentication establishes the principal; it does not grant book access. An independently active membership for that exact book is still required.

The membership target is not a username, email, display name, token ID, token name, external-actor value, caller-supplied actor string or Books ledger ID. No cross-book inference is allowed: a membership in one book says nothing about another book, even within the same tenant.

**Fail-closed resolution rules:**
- Missing, malformed, non-canonical or unsupported tuple fields deny membership resolution.
- A tenant GUID that differs from the target book's independently resolved tenant denies access before actor construction or membership lookup.
- Unknown, deleted, disabled, suspended or ambiguous principals deny access; no fallback to username, email, slug, credential ID or another principal class is permitted.
- A signed token or valid credential proves only the supported authenticated principal; it does not create or imply membership.
- A client-supplied `actor_id`, `principalId`, `principalType`, tenant value or membership/capability flag is never authoritative.
- Existing free-form `book_memberships.actor_id` values are legacy evidence only. #640 owns inventory and any evidence-based mapping. A mapping requires independent source evidence, reviewer and approval, and an immutable audit record. No username/email/display-name/fuzzy match is permitted. Until an individual mapping is verified and approved under #640 and a separately approved implementation applies it, the legacy row remains unresolved and must grant no access under the typed membership contract. The pre-existing actor-string governance consumer remains a transitional gap for #635 to remove; #958 provides the typed lookup but does not wire it into the HTTP routes. The original actor string and source membership history must be preserved.

The policy and lifecycle rules in this document remain a design contract; they do not by themselves authorise production data migration, new HTTP routes or permission changes. The separately authorised #956–#958 implementation provides typed persistence, bounded trusted provisioning and a read-only exact-book lookup as described below. It does not implement invitation acceptance, independent approval, activation, general lifecycle transitions, legacy actor mapping, production membership changes or route authorisation.

## 1.1 Persisted schema foundation — #956

The #956 schema migration establishes storage for the exact membership subject and the minimum lifecycle/version fields needed by later consumers:

- `books.tenant_erp_guid` stores the canonical tenant GUID for a Core book. It is nullable for existing alpha books until a trusted provisioning path binds it, and immutable once set.
- `book_memberships` stores `book_id`, `tenant_erp_guid`, `principal_type` and `principal_id` as separate typed subject fields. A composite foreign key binds the membership tenant to the tenant bound to that exact book. The principal discriminator is constrained to `human`, `integration` or `service_account`; storing the latter does not enable service-account authentication or membership provisioning.
- The legacy `actor_id` column remains only to preserve historical actor strings. A legacy row has no typed subject and is marked `membership_status = 'UNRESOLVED'`; its original membership ID, actor string, role, capability flags, active flag and creation timestamp are preserved. It is not a typed membership and must never be selected by a typed-principal lookup. The pre-existing actor-string governance consumer is not retired by #956 and remains a known transitional authorization gap. #958 supplies the read-only typed lookup contract; #635 must wire it into route enforcement and remove the actor-string authorization path before exact-book enforcement is accepted. No actor string is mapped or inferred.
- Typed rows carry a governed lifecycle status (`PENDING`, `ACTIVE`, `SUSPENDED`, `REVOKED` or `EXPIRED`), optional UTC effective bounds, a positive `membership_version`, a server-defined `capability_policy_version`, and update metadata. Terminal grants can coexist with a later grant; only one non-terminal grant per exact book/tenant/principal/role is permitted.
- The schema enforces canonical UUIDv4 tenant formatting, supported principal types, positive decimal IDs for human/integration principals, complete-or-absent typed subject fields, tenant/book referential integrity, lifecycle/effective-window consistency and role-subject uniqueness. Book/principal/role identity is immutable, membership rows cannot be hard-deleted, terminal `REVOKED`/`EXPIRED` grants cannot be changed, and typed capability/lifecycle changes require exactly the next `membership_version`. Book deletion is restricted while membership history exists.

The typed-membership migration is Core schema version 1; the Bookkeeping System currency-binding migration is Core schema version 2. Both use the shared forward-only migration ledger. The v2 migration adds a Catalog-system-to-canonical-Core-Book binding with immutable currency and first-ledger state; it does not adopt an existing unbound Core book or infer historical currency. The opener dry-run preflights the schema version before baseline initialization, so an older binary rejects a newer Core database without modifying it. Before upgrading an existing on-disk alpha Core database, the opener checkpoints the WAL and writes a timestamped pre-migration database backup; a failed backup prevents the migration from proceeding. The migration is transactional and repeatable. It is a schema migration only: it does not classify, rewrite, delete or authorise any legacy actor row. Existing books remain tenant-unbound until a later trusted provisioning operation binds them from independently verified tenant context.
## 1.2 Trusted internal provisioning boundary — #957

The bounded internal writer is implemented in `src/models/core/membership-provisioning.js` and exported through the Core model facade as `createCoreMembershipProvisioner()`. It is not an HTTP route or client-facing API. Construction requires host-supplied synchronous `resolveBookTenant`, `resolvePrincipal` and `verifyBookCreation` functions; these dependencies are configured by trusted server wiring and are never accepted from request payloads.

The writer enforces these boundaries:

- Every caller identity must be a frozen request context branded by the shared-identity `createTrustedIdentityContext()` factory. Grant requests require a human caller with a current, effective, exact-book ACTIVE OWNER or ADMIN membership. Caller-supplied actor IDs and capability booleans are ignored.
- The host's book-tenant resolver independently returns the canonical tenant GUID for the Core book. It must match the trusted caller context and the immutable `books.tenant_erp_guid` binding. Only the verified book-creation bootstrap can bind a previously unbound book.
- The host's principal resolver must return the exact tenant/type/ID tuple and `isActive: true`. Unknown, disabled, ambiguous, cross-tenant, malformed and unsupported principals fail closed. `service_account` remains unsupported.
- `bootstrapBookOwner()` is limited to a human creator and a host-verified book-creation context. It establishes the first active OWNER and binds the book tenant in one transaction. It cannot replace or supplement an existing typed membership.
- `requestMembership()` creates only non-authorising `PENDING` requests. This writer does not accept invitations, approve requests, activate grants, change roles, suspend or revoke memberships. Those lifecycle operations require separately scoped implementation.
- The initial policy version is server-owned (`core-membership-policy-v1`). This writer supports PREPARER, AUDITOR and VIEWER requests only; it derives all capability flags. Integration principals are limited to AUDITOR/VIEWER. PERSONAL_BOOK accepts no additional membership; SOLE_TRADER accepts read-only AUDITOR/VIEWER requests. OWNER, ADMIN, APPROVER and TREASURER grants are rejected because bootstrap or independent approval is required.
- Requests use the Core idempotency registry and the `core.membership.provision` scope. A duplicate key with a changed payload is rejected; a second key cannot create a duplicate non-terminal grant. The write runs under the shared `BEGIN IMMEDIATE` transaction helper and the schema's unique exact-subject index.
- Membership insertion, idempotency record and append-only audit event commit atomically. Audit failure rolls back the membership and idempotency record. The writer exposes no update method; grants start at version 1, and later state/capability transitions are not silently overwritten.

The first-owner bootstrap is invoked atomically by the existing authenticated `POST /api/v1/core/books` creation handler; the pending-grant request writer remains an internal-only primitive. The bootstrap creates only a typed membership and does not synthesize a legacy `actor_id` row. The pre-existing actor-string governance consumer is still transitional: #958 supplies the typed lookup, while #635 must replace the route's legacy consumer path; no legacy actor mapping is inferred. This does not add a public membership-administration route, invitation workflow, independent-approval workflow, production membership mutation or legacy actor mapping.


## 1.3 Read-only exact-book lookup contract — #958

The read-only consumer is implemented in `src/models/core/membership-lookup.js` and exported as `createCoreMembershipLookup()` through the Core model facade. Construction requires trusted host-supplied synchronous `resolveBookTenant` and `resolvePrincipal` functions; request payloads cannot supply either resolver.

`lookupMembership({ bookId, identityContext })` accepts only a frozen, factory-branded shared-identity context for a supported human or managed-integration principal. It independently resolves the selected book's tenant, checks the persisted immutable book/tenant binding, and resolves the principal's current active state before selecting memberships by the full exact tuple: book ID, tenant ERP GUID, principal type and principal ID. It never queries by `actor_id`, username, display name, email, token/credential ID or partial identity.

The result is an immutable authorization-data envelope. An allowed result includes the exact subject, active role grants, membership IDs/versions, policy-version identifiers and the union of persisted server-owned capability flags. Multiple distinct active roles are supported; duplicate active grants for the same role are treated as ambiguous and denied. Only the known `core-membership-policy-v1` capability policy is accepted. The lookup reads persisted state on every call, so a principal disablement or membership suspension/revocation/effective-window change is reflected by the next lookup; no cache is introduced.

A denied result has `authorized: false` and a stable `reasonCode`. Untrusted/malformed identities, unsupported principal classes, missing/archived or tenant-mismatched books, unresolved/disabled principals, absent or ineffective memberships, invalid policy/state, ambiguous grants, invalid clocks, asynchronous resolver responses and database/resolver exceptions all fail closed. Legacy actor-only `UNRESOLVED` rows have null typed subject fields and cannot enter the exact-match query. The lookup does not itself implement HTTP status mapping, non-enumeration, route guards, idempotency replay checks, caching or session invalidation; those remain owned by #635.

## 2. Membership lifecycle

Membership is an explicit, independently governed grant for one exact Core book and one canonical typed principal. The tenant/book/principal tuple defined in section 1 is immutable for the life of a membership grant. Changing the target principal or book is not an update; it requires revoking the old grant and creating a separately approved grant. A membership is never inferred from tenant membership, a Books ledger permission, role name, identity match, account owner, token scope or access to another book.

### 2.1 States and transition rules

| Current state | Permitted next state | Conditions and authority | Access effect |
|---|---|---|---|
| No grant | PENDING | An authorised OWNER, or an ADMIN within its authority ceiling, creates a versioned request/invitation for one resolved principal, exact book and requested role. | Deny. A request is not membership authority. |
| PENDING | ACTIVE | The exact target has accepted (where acceptance applies), every required independent approval is complete, the grant is within its effective window, and the principal/book remain eligible. | Allow only the approved role capabilities, subject to current policy and all other checks. |
| PENDING | REVOKED | Requester/authorised OWNER cancels, or an authorised security authority rejects/withdraws the request; reason and actor recorded. | Deny; terminal. |
| PENDING | EXPIRED | Invitation/request acceptance window or requested effective window ends before activation. | Deny; terminal. |
| ACTIVE | SUSPENDED | Authorised OWNER or designated security authority suspends for a recorded reason; emergency suspension requires retrospective review. | Deny from the next authorization decision. |
| ACTIVE | ACTIVE (new revision) | A role, capability-policy version or effective-window change is a new versioned request; required approvals and target re-acceptance are obtained before the new revision takes effect. | Existing approved revision remains in force until the new revision commits; no unapproved elevation is effective. |
| SUSPENDED | ACTIVE | Explicit reinstatement with reason, current eligibility check and any approval required by the original privilege level; creates a new membership revision. | Allow only after successful commit and fresh authorization. |
| ACTIVE or SUSPENDED | REVOKED | Authorised OWNER or designated security authority revokes; reason and actor recorded. | Deny from the next authorization decision; terminal. |
| ACTIVE or SUSPENDED | EXPIRED | Server-side UTC evaluation reaches the exclusive effective end. Expiry is deterministic even if a background status updater has not run. | Deny at/after expiry. Terminal. |

`REVOKED` and `EXPIRED` are terminal. They are never reactivated or overwritten; a later grant receives a new membership ID and a new approval/audit trail. `PENDING` and `SUSPENDED` convey no access. Effective start is inclusive and effective end is exclusive; both are UTC instants evaluated by the authorisation decision, not by a background status update. Expiry applies whether the membership is ACTIVE or SUSPENDED. A disabled principal is denied regardless of membership state; re-enabling the principal does not revive a revoked/expired grant or bypass the membership's own effective dates.

Every state change records the prior and resulting state, effective and recorded timestamps in UTC, initiating typed principal, target tuple, exact book, reason, request/version reference, approval evidence and correlation/idempotency identifiers. A change to role, capabilities, target, book or effective window is a versioned governed change with the applicable approvals; it is never a silent in-place overwrite. Membership and audit history are retained and never hard-deleted. Concurrent transitions must use compare-and-set/version checks so stale requests cannot overwrite a newer state.

### 2.2 Invitation and acceptance protocol

An invitation is a pending, non-authorising request bound server-side to:
- exact Core book ID and its tenant GUID;
- the full target typed-principal tuple;
- requested role and server-defined capability-policy version;
- initiating principal and any required approver(s);
- request ID/version, creation time, effective window and invitation expiry.

The invitee is resolved to a canonical principal before an invitation is created. The invitation must not be addressed or accepted solely by matching an email address, username, display name or caller-supplied actor string. Delivery metadata may be used to notify the target, but it is not identity proof.

For human and integration principals, acceptance requires a fresh authenticated context whose tenant GUID, principal type and principal ID exactly equal the invitation's target tuple. The server verifies that the invitation is still pending, unexpired, unrevoked, on the current version, and bound to the same book, role and capability-policy version. Acceptance is single-use and atomic with the transition; duplicate identical submissions return the recorded result, while replay against a changed/consumed/expired request is rejected. A different principal, tenant, book, role or request version cannot accept it.

Service accounts cannot interactively accept invitations. The accountable human owner/issuer identified under #639 must act through a separately authenticated human principal, and an independent approver is required for any privileged capability. The service-account principal itself never accepts, approves or administers its own membership. This does not enable service-account receiver support or issuance.

Invitation secrets, if used by a later implementation, must be high-entropy, single-use, short-lived, stored only as a verifier/hash, and bound to the immutable request version. Possession of an invitation secret is not sufficient by itself: the accepting authenticated principal must still match the target tuple. Secrets and credential material must not be written to audit logs.

A failed or partial acceptance must leave the request non-active. The pending-to-active transition and its audit event commit atomically. No access is granted until both required acceptance and approval conditions are satisfied and the transaction commits.

## 3. Authority and role/capability matrix

Roles map to server-defined capability sets. Clients never submit authoritative booleans such as `can_prepare`, `can_approve` or `can_release_funds`; the server derives capabilities from an approved role/policy decision and persists the resulting decision with its audit evidence.

| Membership role | Default capability boundary | Governance restrictions |
|---|---|---|
| OWNER | Book governance, membership administration and all book capabilities, subject to SoD and explicit approval rules | Cannot remove/demote the last active owner; privileged grants/transfers require independent approval except the documented bootstrap/recovery path |
| ADMIN | Book configuration and management of non-privileged memberships within its authority ceiling | Cannot appoint/demote OWNER, grant ADMIN, grant approval/release authority or approve its own request |
| PREPARER | Prepare permitted book operations; read/write only the resources required for those operations | Cannot approve/release its own prepared operation |
| APPROVER | Approve eligible prepared operations | Must be a different principal from the maker where SoD applies |
| TREASURER | Release funds for approved operations | Cannot approve or release its own prepared operation; release remains separate from approval |
| AUDITOR | Read permitted book records and audit history | Read-only; no membership or business mutation |
| VIEWER | Read-only access to the permitted book surface | No business or governance mutation |

A principal may hold multiple memberships/roles in the same book only through separately approved grants. Effective capabilities are the union of the active, approved role grants, still constrained by book profile, action-specific policy and maker-checker. No client-supplied flags can add capabilities. Custom roles/capabilities are not introduced by this contract.

OWNER/ADMIN membership-management capability is not equivalent to Books ledger access or Catalog Admin authority. A membership grant in one book does not imply any grant in another book.

### Principal-class limits

- **Human:** may hold roles allowed by the authority matrix, subject to independent approval and SoD.
- **Integration:** remains a distinct typed principal. It may receive only explicitly approved non-owner/non-admin capabilities; it is not silently converted to a human or service account.
- **Service account:** requires a named accountable human owner and exact-book, least-privilege membership. It cannot hold OWNER or ADMIN, administer memberships, approve its own grant, impersonate a human or inherit its creator's authority. APPROVER/TREASURER capability requires explicit independent human approval and remains subject to SoD.
- **Catalog Admin:** remains a separate platform authority plane and is not a Core book member by virtue of Catalog Admin status.

## 4. Grant, change and approval authority

1. A grant request is initiated by an active OWNER, or by an ADMIN only within the ADMIN authority ceiling.
2. The target principal is resolved by the server from the canonical tenant/principal registry. A client-provided actor ID is never proof of identity.
3. The target human/integration principal accepts its own pending invitation while authenticated as that principal. Service-account grants are accepted by the accountable human owner/issuer, not by the service account.
4. The server calculates the role's capability set. A request cannot supply or override capability booleans.
5. Grants that add OWNER/ADMIN, APPROVER, TREASURER or other privileged capabilities require an independent approver with sufficient authority. The requester cannot approve their own request; the target cannot approve its own grant.
6. An ADMIN may not approve a grant that exceeds the ADMIN's own authority or grants administrative/approval/release power.
7. Role changes that elevate authority follow the same approval rules as new grants. Reductions, suspension and revocation are auditable and may be executed by an authorised OWNER; emergency suspension may be initiated by a designated security authority with retrospective review.
8. Every approval is bound to the exact pending request/version and payload. Replays cannot approve a changed request.

A first OWNER is established only through the trusted book-creation/bootstrap path. A sole-owner book cannot bypass the governance model to add a second owner; the documented recovery/succession path is required where no independent approver exists.

## 5. Segregation of duties and maker identity

For `MULTI_USER_SOD`, preparation, approval and release are distinct capabilities. The maker is the trusted principal that actually initiated/prepared the operation, resolved server-side from the authenticated request or immutable command origin. A body-supplied `maker_actor_id` is not authoritative and must not influence SoD decisions.

Where policy requires maker-checker, the same principal cannot approve or release its own operation. Multiple roles held by one principal do not defeat this rule. Approval and release are separate decisions with separate capabilities and audit events.

For `SOLE_TRADER`, the single OWNER may hold prepare/approve authority and self-attestation is explicit in the resulting audit context. Additional read-only access may be granted only under the approved authority matrix; no second owner is inferred.

For `PERSONAL_BOOK`, the book has exactly one active human OWNER. That owner's membership must still be checked before any operation. The profile mode is not a blanket authorisation bypass. No additional operational, approval, release or administrative memberships are granted by default; any exception requires a deliberate, audited transition to a multi-user profile and a separately approved membership grant. A disabled/revoked/missing owner leaves the book unavailable for ordinary access until governed recovery.

## 6. Owner succession, last-owner protection and book archival

- Every active book has at least one active OWNER.
- A grant/revoke/role-change transaction must not leave an active book with zero active owners.
- The last OWNER cannot be suspended, revoked, demoted or expired without an atomic succession to another independently verified OWNER or an audited recovery procedure.
- Owner succession is a distinct privileged transition with independent approval where a second owner exists; where no second owner exists, the platform recovery path records evidence, actor, reason and review.
- Personal-book ownership is single-human and cannot be transferred by editing an actor string.
- Archiving a book freezes ordinary membership grants, elevations and business mutations. Security revocation/suspension and audit inspection remain available to the authorised governance/recovery authority. Membership history is retained; restore does not reactivate revoked/expired grants or extend expired terms.

## 7. Suspension, revocation, expiry and cache behaviour

- Suspension and revocation deny the next authorisation decision; no grace period is implied.
- Effective start/end timestamps are evaluated server-side using UTC. Expired memberships deny even if their stored status has not yet been asynchronously updated.
- Revocation is terminal. Re-grant creates a new membership ID with a new approval trail.
- Revoking one membership does not revoke a different book membership; principal disablement is a separate principal-lifecycle event and denies all memberships.
- Authorization is evaluated against current membership state for every protected request. Prefer no positive membership cache. If caching is unavoidable, cache entries require a membership/principal version and synchronously invalidated on every state change; failure to invalidate fails closed.
- Existing sessions/tokens do not preserve a revoked membership. Tenant/principal authentication and exact-book membership are separate checks.

## 8. Audit, atomicity, idempotency and concurrency

Every invitation, acceptance, grant, approval, role/capability change, suspension, reinstatement, revocation, expiry, owner transfer, emergency action and archive-related membership action produces an append-only, hash-chained Core audit event.

The event records at least:
- exact book and immutable membership ID;
- target tenant/principal tuple and role/capabilities;
- action and before/after membership state;
- initiating and approving typed principals (separately);
- reason and evidence reference where required;
- effective/occurred timestamps;
- request ID, correlation ID and idempotency key;
- emergency/break-glass marker and expiry where applicable.

No credential secret, token hash or sensitive authentication material is written to audit state.

The membership mutation and its audit event commit in one database transaction. If audit append/hash-chain persistence fails, the membership mutation rolls back. Concurrent grants/approvals use transactional state/version checks and database uniqueness constraints so only one valid transition wins. Repeated identical idempotent requests return the original result; reusing an idempotency key with a different payload is rejected. A stale approval cannot approve a newer request version.

## 9. Current source findings and implementation gaps

The 26 December 2026 source audit found:

1. `src/models/core/db.js` stores `book_memberships` as `membership_id`, `book_id`, free-form `actor_id`, `role_key`, mutable capability booleans, `is_active` and `created_at`. There are no effective dates, invitation/approval state, revocation actor/reason, owner assignment or membership revision fields.
2. `src/models/core/governance.js` exposes `upsertMembership()`, which updates capability booleans and active state in place. It does not append a membership audit event or record the actor who made the change.
3. `src/controllers/core.js` has no dedicated authenticated membership administration route. The existing governance-context endpoint passes `maker_actor_id` from the request body into SoD evaluation; the implementation contract must instead derive maker identity from trusted request/command context.
4. `src/models/core/audit.js` provides append-only hash-chained audit entries and `src/models/core/db.js` protects the audit table from update/delete. The membership upsert is not currently coupled transactionally to that audit service.
5. `authorizeGovernanceContext()` returns authorised for `PERSONAL_BOOK` before checking membership. Existing `test/integration/core/core-governance.test.js` asserts this behaviour with no membership. The approved contract requires exact active OWNER membership even in personal books; profile mode must not be an authorisation bypass.
6. Existing tests cover basic MULTI_USER_SOD self-approval, SOLE_TRADER self-attestation and the current PERSONAL_BOOK bypass. They do not cover a governed membership HTTP lifecycle, maker-checker administration, owner succession, immediate revocation, audit rollback, concurrent changes or canonical typed-principal mapping.

These are design/audit findings, not claims that implementation has been corrected. #640 owns legacy actor inventory/reconciliation; #638/#639 own canonical principal identity; #635 owns exact-book route enforcement.

## 10. Required verification matrix

The following are planned implementation tests, not existing passing tests.

| Area | Required scenarios | Test layer |
|---|---|---|
| Principal binding | Typed human/integration/service-account grant; tenant mismatch; unknown or unresolved principal; caller-supplied actor spoofing | Service + Core HTTP |
| Invitation | Valid invite, exact target acceptance, expiry, wrong-principal acceptance, replay | Core HTTP |
| Authority | OWNER/ADMIN ceiling, forbidden self-grant, capability escalation, service account cannot administer membership | Service + Core HTTP |
| Role/capability | Each role's allowed capabilities; no caller booleans; multiple roles; no implicit ledger/admin access | Service + Core HTTP |
| Maker-checker | Different maker/approver; same-principal denial; body-supplied maker spoofing; stale approval replay | Service + Core HTTP |
| Lifecycle | Grant, change, suspension, reinstatement, revocation, expiry and new-grant-after-revocation | Service + database |
| Owner rules | Last-owner removal/demotion denial, atomic succession, personal-book single owner, recovery path | Service + database + HTTP |
| Profile modes | MULTI_USER_SOD, SOLE_TRADER self-attestation, PERSONAL_BOOK requires active owner membership, archived book freeze | Service + HTTP |
| Audit | Hash-chain append, before/after attribution, failed audit append rolls back state | Database integration |
| Concurrency/idempotency | Simultaneous grants, conflicting approvals, duplicate identical request, key reuse with changed payload | Database + HTTP |
| Revocation | Next-request denial, no stale session/cache authority, principal disable across memberships | Core HTTP + service |

## 11. Implementation and approval boundary

This contract does not itself add public membership-administration routes, grant memberships outside the bounded trusted bootstrap/pending-request writer, migrate legacy actor strings, or complete runtime lifecycle governance. The typed persistence schema/migration, bounded trusted provisioning and read-only exact-book lookup are implemented under #956–#958, with cross-cutting assurance recorded in #955. Remaining implementation is separately bounded to:
- wiring the typed lookup into #635 route authorization, including denial/non-enumeration and idempotent replay checks;
- replacing the transitional actor-string governance consumer in the Core HTTP path;
- any separately authorised invitation/acceptance, independent approval, activation, suspension/reinstatement, revocation and owner-succession workflows;
- cache/session invalidation only if a future consumer introduces caching (the current lookup reads persisted state on every call);
- any future evidence-based legacy actor reconciliation under #640, with a separately approved data operation.

No production membership migration or data repair is authorised by this design.
