# Tenant-bound principal context

**Status:** In progress under [#643 — Propagate verified ERP tenant identity and typed principals through authentication context](https://github.com/chrissherlock/entry/issues/643). Catalog tenant binding (AC-02.1) and Catalog-mode human principal resolution (AC-02.2) are implemented on the feature branch; exact-head verification and merge are pending. Integration principal typing, token-versioning and receiver-enforcement gates remain incomplete.

## 1. Authority model

### 1.1 Catalog multi-database mode

The Catalog database is the sole authority for a tenant's canonical ERP identity. The authoritative value is `systems.erp_guid`, exposed to server code as `system.erpGuid` by the Catalog system lookup. A tenant slug is only a lookup key; it is not the tenant identity.

The per-tenant ERP database contains `erp_metadata.erp_guid` as a verified mirror. It is not an independent authority and must never override the Catalog value.

### 1.2 ERP metadata verification

For a Catalog system, `catalog.getSystemContext(system.slug)` opens the registered Books database and attaches the ERP store. The ERP opener receives the expected GUID from the Catalog system. The ERP identity verifier rejects missing or malformed metadata, ambiguous identity rows, invalid GUIDs and a GUID that differs from the Catalog expectation. The failure is fail-closed; ordinary authentication must not create, adopt, repair or replace an identity record.

The identity check is performed before the authenticated request is allowed to proceed with a tenant context. The request-binding helper also compares the attached ERP metadata GUID with the resolved Catalog GUID before creating the request identity envelope.

### 1.3 Authenticated request binding

Both Catalog-mode authentication paths use the same trusted binding:

- Human session: the scoped session cookie supplies a tenant slug and session credential. The server resolves the system through the Catalog, opens/verifies its system context, authenticates the session against that tenant's auth store, then binds the Catalog GUID.
- Integration bearer: the bearer token's tenant slug is used only to resolve the Catalog system. The server opens/verifies that system context, authenticates the token against that tenant's auth store, then binds the same Catalog GUID.

After successful verification, the request receives a frozen server-created identity context:

```js
req.identityContext = Object.freeze({
  tenantErpGuid: system.erpGuid,
});
```

The actual implementation additionally requires the attached ERP metadata mirror to be present and equal to the Catalog GUID. If it is missing or differs, the request fails with the safe `ERP_IDENTITY_MISMATCH` identity error. No caller-provided header, body field, query parameter, slug, display name or database filename supplies or overrides this value.

The identity-context HTTP response exposes this server-resolved `identityContext` separately from the existing context token. This AC-02.1 response field is not itself a claim that the existing `erp1` signed-token format is tenant-bound; signed token versioning and claim binding are owned by AC-03.

### 1.4 Human principal resolution — AC-02.2

For the Catalog-mode human-session path, the authentication service resolves the session using a tenant-local SQL join from `sessions.user_id` to `users.id`. The query returns the persisted user row ID; the session resolver rejects expired sessions and disabled users before returning the mapped user. The mapped `req.user.id` is the authoritative human principal source.

The request identity context now carries:

```js
{
  tenantErpGuid: system.erpGuid,
  principalType: 'human',
  principalId: String(req.user.id),
}
```

The principal ID is the canonical decimal representation of the immutable tenant-local `users.id` value. It is not the session token, token hash, username, email, display name or any caller-provided value. The binder rejects a missing, non-positive, unsafe or disabled user identity. The authentication guard independently verifies that the envelope principal ID equals the currently authenticated `req.user.id` before authorising the human session.

An orphaned session whose referenced user row no longer exists cannot pass the inner join; disabled, expired, missing-user and invalid sessions fail closed and do not receive a human principal. Caller-supplied identity-like headers and query parameters are ignored for principal construction. This gate does not yet claim that integration bearers have a typed principal; AC-02.3 owns the stable integration-record principal ID.


## 2. Boundaries and exclusions

- This contract applies to Catalog multi-database tenant authentication.
- Catalog Admin is a separate authority plane and does not receive a tenant Core-principal envelope through this path.
- Single-database local-installation identity is a separate authority case owned by AC-02.6 through AC-02.8.
- **Human principal (AC-02.2):** For a Catalog-mode human session, the principal is resolved only after `ctx.auth.getSessionUser(parsed.token)` has joined the tenant-local `sessions.user_id` to the tenant-local `users.id`, checked session expiry and rejected disabled users. The mapped `req.user.id` is the persisted numeric user-row ID. The request envelope encodes it as the canonical decimal string `principalId`, with `principalType: 'human'`. The binder rejects missing, non-positive, unsafe or disabled user IDs, and `requireAuth` independently checks that the envelope's human principal ID equals the authenticated `req.user.id`. Username, email, display name, caller headers, query parameters and request body fields cannot substitute for the row ID. A missing user row, disabled user or invalid session produces no human principal and the request is denied.
- Integration principal ID remains owned by AC-02.3; generic service tokens remain excluded by AC-02.4.
- Generic service-token principals remain unsupported for Core membership and are explicitly denied by AC-02.4; generic service-account support belongs to #639.
- Signed-token versioning, legacy-token rejection and independent receiver validation remain AC-03 and AC-04 work.

## 3. Implementation and verification evidence

**Implementation branch:** `feat/643-tenant-bound-identity-context`

**Current implementation commits:**
- `0bd4cda0d11f2cae8fad67c0db190d4119d2425d` — bind Catalog tenant GUID to authenticated request context.
- `56d0f1c808ff8a0ff3ad37d03467f3a91f77c51e` — make the verified Catalog identity context mandatory for authenticated multi-database requests and prevent request-property replacement.
- `f26e52f0651928920869a251d7be4ef43c15c77b` — finalise human/integration request-binding and metadata-mismatch regression coverage.

**Changed source and test paths:**
- `src/app.js`
- `test/integration/catalog/request-tracing-auth.test.js`

The focused HTTP regression test exercises both a tenant human session and a managed integration bearer, checks that the request identity GUID equals the fixture's Catalog `systems.erp_guid`, and supplies conflicting caller identity headers to prove they do not override it. The existing ERP metadata mismatch test now exercises the managed integration bearer path as well as the human-session path.

**Execution status:** Tests have been added but have not yet been run on this branch. Do not mark AC-02.1 verified until the focused test and required repository test gates have passed on the exact implementation head and their results are recorded in #643.
