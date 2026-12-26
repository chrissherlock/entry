# Core book-membership governance contract

**Status:** Design contract for #641; not implemented.  
**Owner:** [#641 — Define governed Core book-membership provisioning, change and revocation](https://github.com/chrissherlock/entry/issues/641), under [#637](https://github.com/chrissherlock/entry/issues/637).  
**Consumers:** [#638](https://github.com/chrissherlock/entry/issues/638) typed principal contract; [#639](https://github.com/chrissherlock/entry/issues/639) service-account contract; [#636](https://github.com/chrissherlock/entry/issues/636) Core-book authority; [#635](https://github.com/chrissherlock/entry/issues/635) route enforcement.

## 1. Purpose and non-negotiable boundary

A Core book membership is an explicit, tenant-local grant of a typed principal's authority in one exact Core book. It is separate from authentication, tenant identity, Books ledger access, party identity and cross-book disclosure.

The authoritative principal is the trusted typed identity from #638, extended by #639 for a durable service-account principal:

`{ tenantErpGuid, principalType, principalId }`

The membership target is this trusted principal, not a username, email, display name, token ID, token name, external-actor value, caller-supplied actor string or Books ledger ID. #640 owns evidence-based treatment of existing legacy actor strings. An unresolved legacy row does not confer access.

This is a design contract only. It does not authorise schema changes, membership creation, production data migration, new HTTP routes or permission changes. Those require separately scoped implementation after #637 accepts the contract.

## 2. Membership lifecycle

Membership is an explicit relationship between one exact Core book and one canonical typed principal. A membership is never inferred from tenant membership, a Books ledger permission, role name, identity match, account owner, token scope or access to another book.

The lifecycle states are:

- **PENDING:** an invitation/grant request exists but conveys no access.
- **ACTIVE:** accepted/approved, within its effective period and authorised for the specified book/capabilities.
- **SUSPENDED:** temporarily denied; history and the membership identity remain.
- **REVOKED:** terminal denial; a later grant creates a new membership record and does not reactivate the old record.
- **EXPIRED:** effective end has passed; the grant is denied and retained for history.

Every transition records the prior and resulting state, effective time, initiating principal, reason and approval evidence. Membership rows and audit history are not hard-deleted. A role/capability change is a governed transition, not an in-place silent overwrite.

An invitation targets an already resolvable canonical principal. The target accepts while authenticated as that same principal; a caller cannot accept for another actor by submitting an actor ID. Pending invitations expire and never authorise access. Service accounts cannot interactively accept invitations: their accountable human owner/issuer requests and accepts the grant under the service-account-specific governance rules in #639.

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

This contract does not add routes, alter `book_memberships`, migrate legacy actor strings, grant memberships, or change runtime authorisation. After #637 accepts the contract, implementation should be separately scoped for:
- typed-principal membership persistence and legacy mapping handoff to #640;
- invitation/acceptance and grant/change/approval/suspension/revocation endpoints;
- server-derived role capabilities and maker identity;
- owner/personal-book/archive rules;
- atomic audit and idempotency/concurrency controls;
- exact-book route enforcement integration with #635;
- the full verification matrix above.

No production membership migration or data repair is authorised by this design.
