# Service-account principal and credential contract

**Status:** Design contract for #639; not implemented or enabled.  
**Owner:** [#639 — Define durable service-account identities and Core membership for API principals](https://github.com/chrissherlock/entry/issues/639), under [#637](https://github.com/chrissherlock/entry/issues/637).  
**Architecture consumers:** [#638](https://github.com/chrissherlock/entry/issues/638), [#641](https://github.com/chrissherlock/entry/issues/641), [#636](https://github.com/chrissherlock/entry/issues/636), [#635](https://github.com/chrissherlock/entry/issues/635).

## 1. Purpose and status

A service account is a durable non-human actor. An API token is only a credential used to authenticate that actor. The existing generic service-token model does not establish a durable principal and remains ineligible for Entry.Core until a separately reviewed implementation satisfies this contract.

This document defines the identity, credential, membership, trust and verification requirements. It does not authorise a schema migration, production data change, new service-account API, credential issuance, or enabling service accounts at shared-token receivers.

## 2. Canonical service-account principal

The canonical identity is the tuple:

`{ tenantErpGuid, principalType: "service_account", principalId }`

- `tenantErpGuid` is resolved by the trusted tenant authority defined in #638/#643; it is never accepted from caller-controlled data.
- `principalType` is exactly `service_account`.
- `principalId` is the canonical positive decimal string of an immutable, tenant-local service-account record ID. The tenant GUID is part of the composite identity, so a tenant-local ID is not globally unique by itself.
- The ID is allocated by the tenant's authoritative service-account store, is never changed or reused, and is not derived from a name, slug, owner, credential or external actor.
- Renaming the account, changing its purpose/description, changing accountable ownership, or rotating/revoking a credential does not change the principal identity.

The logical service-account record contains:
- immutable record ID;
- display name and purpose/description (descriptive only);
- enabled/disabled lifecycle state;
- creation and update timestamps;
- creator's trusted typed principal reference;
- disable timestamp, responsible principal and reason when disabled;
- references to append-only governance/audit events.

An account must not be hard-deleted while credentials, memberships, audit records or historical references exist. Disablement/tombstoning preserves identity and history. Re-enablement, if ever permitted, is a separately approved governance action and does not restore revoked credentials or memberships automatically.

Accountable human ownership is a governed, effective-dated relationship, not the service-account principal and not a mutable free-form owner string. Ownership transfer and succession follow #641. The creator is recorded for attribution but does not become the principal or inherit the account's authority.

## 3. Credential binding and lifecycle

The relationship is one service account to zero or more credentials, and each service-account credential belongs to exactly one service account.

- A credential record has a unique credential ID, token hash, non-secret display prefix, issuer, creation time, optional expiry, revocation time/reason and last-used metadata.
- Raw token material is shown only at issuance and is never stored, logged, placed in audit payloads, or returned by list/read operations. Only a one-way verifier/hash is persisted.
- Authentication first verifies the credential, its expiry and revocation state, then resolves its exact service-account record in the same tenant database.
- Missing, malformed, disabled, tombstoned, ambiguous or cross-tenant service-account resolution fails closed.
- Multiple credentials may be active concurrently for controlled rotation. Rotation creates a new credential for the same principal; any overlap is bounded by explicit expiry and operator policy. Revoking one credential does not revoke sibling credentials.
- Disabling the principal blocks every credential bound to it. Re-enabling a principal never silently reactivates revoked/expired credentials.
- Credential IDs, token hashes, prefixes, token names, owner/issuer metadata and permission scopes are not principal IDs.

The existing generic `api_tokens` path remains a distinct legacy credential class when no durable service-account binding exists. Existing generic tokens must not be automatically assigned to service accounts based on token name, prefix, creator, owner metadata, permissions or usage. Existing integration-backed credentials remain bound to integration records and must not be converted to service accounts.

The physical schema may use an explicit service-account foreign-key binding on credential records or a separate credential relation. Whichever implementation is selected must enforce the logical one-credential-to-one-principal relationship, prevent a credential from being simultaneously bound to an integration and service account, and preserve existing unbound generic tokens without granting them Core eligibility.

## 4. Core membership and capability boundary

A service-account principal receives no Core authority merely by existing or authenticating. Each grant is an explicit membership in one exact Core book with an enumerated capability set and effective lifecycle.

- No active membership means deny.
- Membership in book A does not imply membership in book B.
- No wildcard/all-books membership is implied.
- Books ledger access, all-ledger flags, API-token permission scopes, integration ownership, creator/owner identity, human roles or Catalog Admin authority do not create Core membership.
- The operation must satisfy both the exact-book membership capability and any narrower credential/API scope that applies. Credential scopes may restrict; they cannot widen membership.
- Membership expiry, suspension or revocation takes effect on the next authorisation decision. Stale cache/session state must not preserve access.
- The service account cannot impersonate a human, self-assign an actor, approve its own privileged grant, or supply tenant/principal/book authority through request data.

#641 owns the general membership grant/change/revocation lifecycle, maker-checker, owner succession and audit model. #639 supplies the service-account-specific principal and least-privilege requirements to that contract.

## 5. Authentication and shared identity propagation

The issuer resolves an active credential to its durable service-account record using the authenticated tenant's own database. Only after credential and principal checks succeed may the trusted server create the envelope:

```json
{
  "tenantErpGuid": "<server-resolved tenant GUID>",
  "principalType": "service_account",
  "principalId": "<canonical positive tenant-local record ID>"
}
```

The existing `erp2` signed-context format carries identity; it does not itself grant a downstream resource permission. Descriptive claims such as account name, credential name, owner, token prefix, ledger selection or caller-supplied actor values never establish identity or authority.

### Receiver requirements

The #643 receiver foundation is complete for the currently supported `human` and `integration` principal types: it verifies signed context, independently resolves the receiving tenant, compares tenant GUIDs and rejects unsupported or mismatched principal context. It does **not** currently enable `service_account`: the current receiver allowlist is human/integration only.

A later service-account implementation must explicitly:
1. extend the trusted identity-context constructor and every relevant receiver's supported-principal allowlist to `service_account`;
2. validate canonical positive decimal `principalId` and the signed tenant GUID;
3. independently resolve the receiving tenant before comparing the signed tenant claim;
4. resolve the service-account record/status through a trusted tenant-local authority (or an equivalently strong authoritative status mechanism); a valid signature alone is insufficient;
5. reject unknown, disabled, tombstoned, unsupported, pre-attached, mismatched and cross-tenant principals before actor construction or authorisation;
6. evaluate the receiver's own resource permissions separately; the identity token is not a membership grant or a cross-book disclosure grant.

If a receiver cannot resolve current service-account status or cannot apply its own authorisation policy, it must fail closed. No service-account token may be enabled merely because #643's human/integration receiver checks passed.

## 6. Governance and audit

#641 defines the general authority matrix. Service-account-specific governance must include:
- a named accountable human owner and controlled succession;
- a permitted issuer and recorded trusted issuer identity;
- approval independent of the requester for privileged account creation, capability grants and elevation;
- least-privilege capabilities and exact-book scope;
- an emergency disable path with reason and immutable audit;
- append-only records for create, approve, owner change, credential issue/rotation/revocation, disable/reenable and membership grant/change/revocation;
- audit events with actor principal, target service-account ID, affected book/capabilities, reason/evidence reference, effective time, request/correlation ID and before/after state (never token material).

Failure to append required audit evidence must fail the governed mutation atomically; it must not leave an unaudited privileged state change.

## 7. Required verification matrix

These are planned implementation tests, not claims that executable service-account tests exist.

| Area | Required positive case | Required negative/lifecycle cases |
|---|---|---|
| Identity | Active credential resolves the same `service_account` principal ID | ID/name/owner/token changes cannot substitute identity; malformed, missing or cross-tenant ID denied |
| Credential multiplicity | Two active credentials resolve one principal | Credential bound to two principals; integration + service-account double binding; unknown token |
| Rotation | New credential overlaps within approved window; principal/membership stable | Revoked/expired old credential denied; sibling credential unaffected |
| Principal lifecycle | Enabled principal with active credential authenticates | Disabled/tombstoned/orphaned principal blocks all credentials; re-enable does not revive revoked credentials |
| Tenant binding | Same-tenant signed service-account context passes identity validation | Wrong tenant, invalid signature, expired token, unsupported type, altered principal ID or pre-attached actor denied |
| Receiver | Receiver resolves principal and applies its own resource policy | Missing status resolver, unknown/disabled principal, stale status/cache and cross-tenant replay fail closed |
| Core membership | Explicit active membership grants only listed capabilities in one book | No membership, wrong book, expired/revoked membership, unlisted capability and broad-admin/ledger-only access denied |
| Governance | Independent approval and owner succession are auditable | Self-approval, unowned account, failed audit append, replayed or conflicting change denied |
| Impersonation | Audit attributes action to service-account principal | Human ID, external-actor header, body actor ID or creator metadata cannot impersonate a human |

Test layers must include authentication/service tests, HTTP integration tests at the Core boundary, receiver integration tests for each shared-token receiver class, and governance/audit tests. Each test must identify the enforcement boundary and observable denial/audit result. A design matrix is not evidence that the future tests have passed.

## 8. Explicit non-goals and implementation gate

This contract does not:
- enable generic service tokens for Core;
- implement service-account schema, CRUD APIs, credential management or UI;
- grant any service account a Core book membership;
- add `service_account` to the current shared-token receiver allowlist;
- migrate or infer ownership for existing generic tokens;
- convert integration records or credentials;
- change Books ledger permissions or create a Core-book-to-ledger mapping;
- perform production data changes.

Implementation must be separately scoped after #637 accepts this contract and #641 supplies the governed membership lifecycle. The implementation must include receiver-specific `service_account` support and exact regression evidence before any service-account identity token is enabled.
