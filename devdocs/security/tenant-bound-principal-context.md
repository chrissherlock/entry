# Tenant-bound principal context

**Status:** #643 AC-02 (8/8), AC-03 (4/4), AC-04 (4/4), and AC-05.1–AC-05.3 are verified and merged. The erp2 cutover and legacy-format retirement were completed by [#939](https://github.com/chrissherlock/entry/issues/939) / [PR #940](https://github.com/chrissherlock/entry/pull/940). AC-05.4 documentation reconciliation is in progress; AC-05.5 exact-head verification and handoff to #638 remain.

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

The identity-context HTTP response exposes this server-resolved `identityContext` separately from the signed context token. Token issuance must pass this trusted envelope into the issuer; the issuer must not infer it from descriptive context fields or caller-controlled values. The signed-token cutover, including rejection and removal of the legacy format, was completed by [#939](https://github.com/chrissherlock/entry/issues/939) and merged in [PR #940](https://github.com/chrissherlock/entry/pull/940).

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

### 1.5 Integration principal resolution — AC-02.3

For Catalog-mode bearer authentication, the tenant-local authentication service first resolves the credential by its stored token hash and validates revocation and expiry. When the authenticated token row has a non-null `api_tokens.integration_id`, the service must resolve that exact ID from the same tenant-local `integrations` table. A malformed/non-positive ID, lookup failure, missing row or disabled integration rejects authentication. A credential explicitly linked to an integration must never fall back to a generic service-token identity when its integration row cannot be resolved.

The request identity context carries the stable integration-record ID:

```js
{
  tenantErpGuid: system.erpGuid,
  principalType: 'integration',
  principalId: String(authenticatedIntegration.integrationId),
}
```

The principal ID is the canonical decimal representation of the persisted tenant-local `integrations.id`. It is not `api_tokens.id`, the token hash, token prefix, credential name, integration slug, application name or owner metadata. The authentication result retains `tokenId` separately as credential lifecycle metadata. The request binder accepts only the authenticated integration result, rejects invalid/disabled/ambiguous principal data, and freezes the envelope. The request guard independently checks the integration principal type and ID against that authenticated result.

Credential rotation revokes/replaces the credential while retaining the integration record, so the principal ID remains stable across re-issue. Authentication occurs against the resolved tenant's own database; a credential looked up in another tenant database does not resolve. Missing, disabled and cross-tenant integration credentials fail closed. Generic service tokens with no `integration_id` do not receive an integration principal; their Core membership denial is owned by AC-02.4 and durable service-account identity remains in #639.

### 1.6 Generic service-token denial at the Core boundary — AC-02.4

Generic service-token authentication remains available for the non-Core scopes it is explicitly granted, but it does not establish a durable Core principal. The authentication result identifies such credentials as `principalType: service_token` with `isServiceToken: true`; `tokenId`, token name and owner metadata are credential/attribution data, not a principal identity. No `principalId` is added to the request identity context for a generic token.

The Entry.Core router applies its own principal eligibility guard after normal authentication. A generic service token is denied with HTTP 403 and `CORE_PRINCIPAL_REQUIRED` before any Core controller resolves an actor, checks membership or mutates Core state. The denial is based on the authenticated credential class, not its numeric token ID, name, owner metadata or caller-supplied actor fields. Authenticated integration bearers with their AC-02.3 typed integration principal remain distinct and are not classified as generic service tokens.

Durable service-account identity and any future Core eligibility for that principal type remain owned by [#639](https://github.com/chrissherlock/entry/issues/639). AC-02.4 deliberately does not invent a principal from generic token metadata; when #639 defines a durable service-account record and envelope, the Core guard must be explicitly extended to validate that record-backed principal.


### 1.7 Caller-controlled identity and Catalog Admin separation — AC-02.5

The tenant principal is constructed only from the trusted server-resolved tenant and authenticated tenant-local record. The binder does not read identity authority from request headers, query parameters or body fields. The resulting `req.identityContext` is a frozen object installed as a non-writable, non-configurable request property. Usernames, email addresses, display names, tenant slugs, token names, credential IDs, external actor values and caller-supplied actor IDs remain descriptive or attribution data; none can create or replace `principalType` or `principalId`.

The `X-External-Actor` header may be retained on the authenticated token user as `externalActor` for attribution. It is not copied into the identity envelope and cannot replace the authenticated human or integration principal. Core actor resolution for a Catalog-mode request uses the server-authenticated request context rather than the body-supplied `actor_id`.

Catalog Admin is a separate authority plane. A Catalog Admin session is resolved as `req.catalogUser`, not as a tenant `req.user`, and receives no tenant ERP identity context. The tenant `requireAuth` boundary explicitly rejects such a session with HTTP 401 `CATALOG_ADMIN_NOT_TENANT_PRINCIPAL`; it cannot be converted into an ERP/Core principal by supplying user, tenant, actor or principal fields. Catalog administration continues through its dedicated authorization middleware and APIs.

The Catalog Admin change-package promotion route (`POST /api/v1/catalog/packages/:id/promote`) is a concrete privileged platform-to-Books operation under this separate authority plane. It uses `requireCatalogAuth` and the Catalog audit-context middleware, not a tenant principal envelope. The Catalog audit context captures the stable Catalog actor ID and request ID; when the promotion applies configuration or an optional opening-balance journal to Books, the Books migration audit must preserve a durable reference to that Catalog principal and audit/request record while keeping `actor_user_id` null rather than impersonating a tenant Books user. Current source records the Catalog username/`catalog_admin` role and package/target/stage metadata in Books, but does not persist the Catalog audit-event/request ID; #1102 owns initiator provenance and #1103 owns the cross-store audit link. This is a narrow, separately authorised migration operation, not a new tenant identity or general module permission.

### 1.8 Single-database local identity authority — AC-02.6 through AC-02.8

Single-database mode has no Catalog system row. Its canonical tenant identity is therefore the singleton `erp_metadata.erp_guid` stored in the same SQLite database used by `createApp(db)`. This is a distinct authority for this operating mode; it does not change Catalog mode, where `systems.erp_guid` remains canonical and the separate ERP metadata row remains only a verified mirror.

The implementation contract is:

- `ensureLocalErpIdentitySchema(db)` creates only the local `erp_metadata` singleton table, `erp_identity_bootstrap_audit` singleton table and immutable UPDATE/DELETE guards. It never inserts an identity row.
- `resolveLocalErpIdentity(db)` requires the expected schema and guards, exactly one row with `id = 1`, a UUIDv4 value and exactly one matching bootstrap audit row. The audit row is an independent consistency check for unexpected GUID changes.
- Single-database `requireAuth` resolves the local identity from the active Books database for each authenticated request and constructs the same frozen `{ tenantErpGuid, principalType, principalId }` envelope. Human IDs come from the authenticated user row; enabled integration IDs come from the authenticated integration record; generic service tokens remain untyped and denied at the Core boundary.
- `GET /api/v1/identity/context` exposes the verified local GUID in both `context.erpGuid` and `identityContext.tenantErpGuid`. A caller-supplied `X-ERP-Id` cannot replace it.
- Missing identity, malformed/ambiguous schema, missing immutability guards or a mismatch between the identity row and bootstrap audit fail closed. No automatic identity generation, replacement or repair occurs.
- The explicit one-time command is `npm run identity:bootstrap-local -- --database "/absolute/path/to/books.db" --actor "operator" --reason "reason" --confirm`. It requires an existing eligible Books database, rejects Catalog-managed targets, generates the UUID internally and atomically commits the identity and operator audit rows.
- Repeat bootstrap is refused. If identity/audit insertion fails, both rows roll back. The schema-only tables may remain; an empty, consistent schema can be bootstrapped explicitly after the failure is understood.

The single-database identity implementation was merged in [PR #938](https://github.com/chrissherlock/entry/pull/938) as commit `ac27e4bbc10f2a16e21ae5d5c5fe3bf7645fae4a`; exact-head CI [run 51930944839](https://github.com/chrissherlock/entry/actions/runs/51930944839) passed. The operator runbook is `docs/operations/tenant-bound-principal-context-runbook.md`.

### 1.9 Single supported signed context-token contract — #939

The sole supported shared-identity context-token format is the signed `erp2` format. Its HMAC-SHA256-protected payload includes:

```json
{
  "tokenVersion": 2,
  "tenantErpGuid": "<canonical tenant UUIDv4>",
  "principalType": "human | integration",
  "principalId": "<canonical positive tenant-local record ID>",
  "iat": 0,
  "exp": 0
}
```

The payload may also carry descriptive session/context claims such as username, display name, active entity/ledger, system slug, duty, roles and app entitlements. Those descriptive claims do not replace the typed identity envelope. For a human principal, the principal ID is the authenticated tenant-local user row ID; for an integration principal, it is the stable authenticated integration-record ID, not the API credential ID.

Issuer requirements:
- Every issuer requires the frozen, server-resolved `req.identityContext` (or an equivalent trusted server-created envelope) and signs all identity claims into the payload.
- `authenticate()` and `switchContext()` must receive the trusted envelope explicitly; missing or malformed identity fails closed.
- GET and POST `/api/v1/identity/context` pass the request's trusted envelope to the shared issuer.
- No issuer may reconstruct tenant or principal identity from legacy claims, usernames, slugs, token IDs, request bodies or headers.

Verifier requirements:
- Accept exactly the current token version; reject unknown/retired versions before returning claims.
- Validate canonical base64url encoding, HMAC signature using constant-time comparison, required integer issue/expiry times, expiry, token version and the complete typed envelope.
- Reject missing, malformed, unsupported or non-canonical tenant/principal claims.
- A legacy token is never translated, upgraded or silently renewed. A user must complete fresh authentication and server-side identity resolution to receive a new token.

Receiver requirements:
- Every receiver validates the token before constructing an actor and independently compares its tenant claim with the tenant it serves. Signature validity alone is not tenant authorisation.
- Bearer and `X-Entry-Identity` transports use the same strict verifier; no prefix-only dispatch or alternate compatibility path is permitted.
- Mounted receivers may use only the authenticated, frozen upstream request identity; caller-pre-attached actor state is not a substitute for receiver validation.

The #939 cutover is not yet verified. The current feature branch contains the new issuer, strict new-version verifier, migrated Books issuance routes and initial Leasing/test changes; exhaustive receiver enforcement, full negative tests, final documentation review and exact-head CI remain required before this contract can be described as fully implemented.

### 1.10 Common human and integration envelope across operating modes — #643 AC-04.1

Both supported operating modes expose the same trusted request-envelope schema:

```json
{
  "tenantErpGuid": "<canonical tenant UUIDv4>",
  "principalType": "human | integration",
  "principalId": "<canonical positive tenant-local record ID>"
}
```

Only the authoritative tenant resolver varies by mode. Catalog mode takes the tenant GUID from the resolved Catalog `systems.erp_guid` and verifies the ERP metadata mirror; single-database mode takes it from the validated, audited local `erp_metadata.erp_guid`. In either mode, a human session binds the persisted authenticated user-row ID as a decimal-string `principalId`, while a managed integration bearer binds the persisted integration-record ID reached through its credential record. The credential/token ID is never the integration principal ID. Generic service tokens remain outside the supported human/integration envelope and are not promoted to a typed Core principal.

The HTTP regression coverage is split by operating mode: `test/integration/catalog/request-tracing-auth.test.js` exercises Catalog human-session and managed-integration bearer requests; `test/integration/books/local-erp-identity.test.js` exercises the equivalent single-database paths and compares the common schema, local tenant GUID, principal type/ID source and signed claims. The receiver must consume this common contract without depending on which operating mode issued it.

## 2. Boundaries and exclusions

- This contract applies to Catalog multi-database tenant authentication.
- Catalog Admin is a separate authority plane and does not receive a tenant Core-principal envelope through this path.
- Single-database local-installation identity is a separate authority case owned by AC-02.6 through AC-02.8.
- **Human principal (AC-02.2):** For a Catalog-mode human session, the principal is resolved only after `ctx.auth.getSessionUser(parsed.token)` has joined the tenant-local `sessions.user_id` to the tenant-local `users.id`, checked session expiry and rejected disabled users. The mapped `req.user.id` is the persisted numeric user-row ID. The request envelope encodes it as the canonical decimal string `principalId`, with `principalType: 'human'`. The binder rejects missing, non-positive, unsafe or disabled user IDs, and `requireAuth` independently checks that the envelope's human principal ID equals the authenticated `req.user.id`. Username, email, display name, caller headers, query parameters and request body fields cannot substitute for the row ID. A missing user row, disabled user or invalid session produces no human principal and the request is denied.
- **Integration principal (AC-02.3):** A Catalog-mode integration bearer is resolved by token hash and its non-null `api_tokens.integration_id` must resolve to an enabled row in the same tenant-local `integrations` table. The request envelope uses that persisted row ID as `principalId`, not the credential/token ID. Rotation changes credentials without changing the integration record/principal ID. Missing, disabled, malformed or cross-tenant references fail closed. Generic service tokens remain excluded by AC-02.4.
- Generic service-token principals remain unsupported for Core membership and are explicitly denied by AC-02.4; generic service-account support belongs to #639.
- Signed-token versioning and legacy-token retirement are verified in AC-03 and #939/PR #940; independent receiver tenant and trusted-envelope enforcement are verified in AC-04. The exhaustive negative-token matrix, including malformed/missing claims and receiver-level invalid-token rejection over both transports, is completed under AC-05.1.

## 3. Implementation and verification evidence

The implementation is merged and verified in dependency order:

- **AC-02 — Trusted tenant and principal binding (8/8):** Catalog human/integration binding, generic service-token denial, caller-identity rejection, and single-database local identity/bootstrap. The local implementation is [PR #938](https://github.com/chrissherlock/entry/pull/938), commit ac27e4bbc10f2a16e21ae5d5c5fe3bf7645fae4a; exact-head CI [#51930944839](https://github.com/chrissherlock/entry/actions/runs/51930944839) and profiling [#51930944835](https://github.com/chrissherlock/entry/actions/runs/51930944835) passed. No live bootstrap was performed.
- **AC-03 — Signed token contract (4/4):** The erp2 / tokenVersion 2 cutover and retirement of legacy erp1 were merged in [PR #940](https://github.com/chrissherlock/entry/pull/940), exact-head CI [#51933414352](https://github.com/chrissherlock/entry/actions/runs/51933414352) passed. Descriptive-slug stability and real signed cross-tenant replay were merged in [PR #942](https://github.com/chrissherlock/entry/pull/942); CI [#51936559279](https://github.com/chrissherlock/entry/actions/runs/51936559279) and profiling [#51936559311](https://github.com/chrissherlock/entry/actions/runs/51936559311) passed.
- **AC-04 — Receiver and lifecycle enforcement (4/4):** Common Catalog/local envelope semantics merged in [PR #943](https://github.com/chrissherlock/entry/pull/943), CI [#51937782544](https://github.com/chrissherlock/entry/actions/runs/51937782544) and profiling [#51937782539](https://github.com/chrissherlock/entry/actions/runs/51937782539) passed. Independent receiver tenant binding is [PR #941](https://github.com/chrissherlock/entry/pull/941), CI [#51935647606](https://github.com/chrissherlock/entry/actions/runs/51935647606). Pre-attached actor rejection is [PR #944](https://github.com/chrissherlock/entry/pull/944), CI [#51938906925](https://github.com/chrissherlock/entry/actions/runs/51938906925) and profiling [#51938906896](https://github.com/chrissherlock/entry/actions/runs/51938906896) passed. Clone/restore-as-new source-token rejection and same-tenant recovery are [PR #945](https://github.com/chrissherlock/entry/pull/945), CI [#51939660195](https://github.com/chrissherlock/entry/actions/runs/51939660195) and profiling [#51939660121](https://github.com/chrissherlock/entry/actions/runs/51939660121) passed.
- **AC-05.1 — Negative token matrix:** Merged in [PR #946](https://github.com/chrissherlock/entry/pull/946); exact-head CI [#51940719484](https://github.com/chrissherlock/entry/actions/runs/51940719484) and profiling [#51940719447](https://github.com/chrissherlock/entry/actions/runs/51940719447) passed.
- **AC-05.2 — Actor spoofing, replay and identity stability:** Merged in [PR #949](https://github.com/chrissherlock/entry/pull/949), commit 60df76f3be22983c26a311c247a92f4db1c600d7; exact-head CI [#51942632358](https://github.com/chrissherlock/entry/actions/runs/51942632358) and profiling [#51942632372](https://github.com/chrissherlock/entry/actions/runs/51942632372) passed.
- **AC-05.3 — Principal-class matrix:** Merged in [PR #950](https://github.com/chrissherlock/entry/pull/950), commit 4fa78d15266b0e24b45dff26c9d118d3906d43f9; exact-head CI [#51943194982](https://github.com/chrissherlock/entry/actions/runs/51943194982) passed. This PR changed documentation only; the unchanged test/code head had already passed full-suite profiling [#51942632372](https://github.com/chrissherlock/entry/actions/runs/51942632372).

The five canonical documents are the subsystem contract (this file), the [operator runbook](../../docs/operations/tenant-bound-principal-context-runbook.md), the [global security-hardening programme](security-hardening-program.md), the [test invariant matrix](../testing/test-invariant-matrix.md), and the [test-suite inventory](../testing/test-suite-inventory.md). AC-05.4 reconciles these documents against source, accepted #642 authority decisions and the exact regression evidence. AC-05.5 remains responsible for final exact-head verification and the evidence handoff to [#638](https://github.com/chrissherlock/entry/issues/638).

## 7. Shared-token receiver tenant binding — AC-04.2

The repository-wide receiver inventory for #643 identifies one active shared-identity receiver: createLeasingRouter() in apps/leasing/app.js. The router is mounted by src/app.js at both /leasing and the legacy /leases alias; these are two route prefixes to the same receiver, not separate implementations. The default standalone apps/leasing/server.js entrypoint does not configure verifyContextToken. A separately configured standalone instance that injects verifyContextToken is also a receiver and must inject its own trusted resolveTenantErpGuid implementation; the cross-module integration test now exercises this configuration. Both mounted and configured standalone modes use the same receiver guard.

When a shared context token is configured, the Leasing guard now calls the injected resolveTenantErpGuid(req) before constructing req.user. In Catalog mode the host resolver re-reads the Catalog system by the server-attached system slug, obtains its system context, and requires the ERP metadata mirror to equal the Catalog systems.erp_guid. In single-database mode it calls resolveLocalErpIdentity(dbOrCatalog). Missing/unresolvable identity fails closed with RECEIVER_TENANT_UNAVAILABLE; malformed or mismatching signed/resolved GUIDs fail with HTTP 401 TENANT_IDENTITY_MISMATCH.

Focused HTTP regression tests cover matching tenant acceptance, cross-tenant signed-token rejection, fail-closed resolver absence, and the separately configured standalone receiver using an independently injected Catalog tenant resolver. The independent tenant-comparison gate was verified and merged in PR [#941](https://github.com/chrissherlock/entry/pull/941); exact-head CI [#51935647606](https://github.com/chrissherlock/entry/actions/runs/51935647606) passed. Pre-attached actor bypass is separately verified under AC-04.3 in [PR #944](https://github.com/chrissherlock/entry/pull/944), with exact-head CI [#51938906925](https://github.com/chrissherlock/entry/actions/runs/51938906925) and profiling [#51938906896](https://github.com/chrissherlock/entry/actions/runs/51938906896) passed.


## 8. Descriptive slug changes, credential rotation and tenant replay — #643 AC-03.4

The canonical tenant identity is the Catalog-resolved `systems.erp_guid` (or the verified local `erp_metadata.erp_guid` in single-database mode), and the principal identity is the authenticated tenant-local user/integration record ID. A descriptive `activeSystemSlug` claim is context/navigation metadata, not either identity value. Changing that descriptive claim must not change `tenantErpGuid`, `principalType` or `principalId`. The shared-identity lifecycle test changes the session's descriptive active-system slug and asserts exact before/after tenant and principal claims.

Credential rotation is already exercised by the AC-02.3 integration test: the replacement credential has a different credential/token ID while resolving to the same persisted integration record ID and therefore the same typed principal. The revoked credential is rejected.

A correctly signed token for tenant A must still be rejected when presented to a receiver independently configured for tenant B. The AC-03.4 cross-module regression uses a real `erp2` token and the production shared-identity verifier against a separate Leasing receiver whose resolver returns tenant B; it expects HTTP 401 `TENANT_IDENTITY_MISMATCH`. AC-03.4 was verified and merged in [PR #942](https://github.com/chrissherlock/entry/pull/942); exact-head CI [#51936559279](https://github.com/chrissherlock/entry/actions/runs/51936559279) and profiling [#51936559311](https://github.com/chrissherlock/entry/actions/runs/51936559311) passed. The Catalog storage slug itself is a routing/storage key and is not renamed by this test; no slug rename API exists, and changing that key would be a separate Catalog lifecycle/path operation, not a token identity mutation.

## 9. Pre-attached actor and trusted-envelope enforcement — AC-04.3

A receiver must not treat the presence of `req.user` as proof of authentication. When an actor or identity context is already attached, the Leasing receiver re-runs its configured upstream `requireAuth` middleware rather than returning early. In mounted mode this runs the host's authentication and identity binders; in a configured standalone receiver, the callback must attach a trusted request envelope created by `createTrustedIdentityContext()`.

The shared-identity package marks only envelope objects created by that factory in an in-process `WeakSet`. Freezing an object or supplying plausible fields does not make a caller-created object trusted. Before accepting an upstream actor, Leasing requires a trusted typed human/integration envelope, verifies that the principal type and ID match `req.user`, independently resolves the receiver tenant and compares its GUID with the envelope tenant. Missing/forged/partial context, actor/principal conflict, stale/cross-tenant context, unavailable receiver identity and unsupported principal types fail closed. A token-authenticated actor receives the same trusted envelope only after token signature and tenant validation.

Regression coverage in `test/integration/modules/leasing/entry-leasing-module-http.test.js` exercises forged actors, frozen-but-untrusted partial context, stale tenant context, actor/principal conflict and valid trusted upstream context. `test/integration/cross-module/master-plan-unification.test.js` exercises the mounted Leasing route with the host-created envelope. AC-04.3 was verified and merged in [PR #944](https://github.com/chrissherlock/entry/pull/944); exact-head CI [#51938906925](https://github.com/chrissherlock/entry/actions/runs/51938906925) and profiling [#51938906896](https://github.com/chrissherlock/entry/actions/runs/51938906896) passed.

## 10. Clone-as-new, restore-as-new and same-tenant recovery — AC-04.4

A signed source-tenant erp2 context token must not authenticate against a clone-as-new or restore-as-new tenant. Both operations allocate a fresh Catalog ERP GUID (and fresh module GUIDs); every shared-token receiver independently resolves the target tenant GUID and rejects the source token with TENANT_IDENTITY_MISMATCH. Source Books sessions and service/API bearer tokens are also excluded from new-tenant targets: clone modes and restore-as-new clear copied sessions/API tokens, disable copied accounts and discard password hashes, disable copied integration principals, and deactivate webhook subscriptions while clearing signing secrets. Those credential controls are exercised by the existing #645 clone and restore integration suites.

Same-tenant recovery is a distinct positive case, not a fallback for a new tenant. It is accepted only against the exact ACTIVE target and exact path generation with matching source/target ERP and module identity maps. The target ERP GUID, module GUIDs and path-generation ID remain unchanged; the generation stays ACTIVE and its exclusive mutation claim is released after successful recovery. A source erp2 token remains valid only against that same canonical tenant identity. A tombstoned ERP/module identity is permanently ineligible for overwrite or reactivation; archive recovery after tombstoning must use restore-as-new with fresh identities. The tombstone regression is in test/integration/catalog/restore-books-identity-references.test.js.

The AC-04.4 cross-module regression in `test/integration/cross-module/master-plan-unification.test.js` issues a real signed source-tenant `erp2` token, verifies it against the source receiver, rejects it against the actual clone-as-new and restore-as-new target GUIDs, and accepts it again after exact same-tenant recovery. AC-04.4 was verified and merged in [PR #945](https://github.com/chrissherlock/entry/pull/945); exact-head CI [#51939660195](https://github.com/chrissherlock/entry/actions/runs/51939660195) and profiling [#51939660121](https://github.com/chrissherlock/entry/actions/runs/51939660121) passed. All Catalog operations use disposable test fixtures; no live clone, restore, overwrite or tenant mutation is performed.

### Negative token and receiver matrix — #643 AC-05.1

The verifier accepts only a three-part compact `erp2` token with canonical base64url payload/signature encoding, a valid HMAC-SHA256 signature, a JSON object payload, `tokenVersion: 2`, a canonical tenant UUID, a supported typed principal (`human` or `integration`) with a positive safe decimal principal ID, and safe-integer `iat`/`exp` claims satisfying the bounded future-issued-at allowance and unexpired ordering. Missing tenant, principal type/ID, issue time or expiry; malformed tenant/principal/time claims; unsupported token prefix or tokenVersion; malformed segment count/encoding/JSON; invalid signature; and expired tokens all return no claims. No invalid token reaches authorisation.

The Leasing receiver returns HTTP 401 `INVALID_IDENTITY_TOKEN` for invalid signed-context tokens over both `X-Entry-Identity` and Bearer transports, before tenant or route authorisation. A correctly signed token for another independently resolved tenant is separately rejected with HTTP 401 `TENANT_IDENTITY_MISMATCH`. The retired, correctly signed `erp1` fixture is rejected over both transports. The executable cases are in `test/integration/cross-module/master-plan-unification.test.js`; this is cross-module HTTP integration evidence, not merely direct verifier testing.



## 11. Actor spoofing, tenant replay and identity stability — #643 AC-05.2

The AC-05.2 regression matrix binds identity only to server-authenticated tenant and principal records:

- **Caller-controlled actor metadata:** `test/integration/catalog/request-tracing-auth.test.js` sends body fields (`actor_id`, `userId`, `principalId`, username/email/display name, slug, token name, credential/integration IDs and `externalActor`) and identity headers (`X-User-Id`, `X-Principal-Id`, `X-External-Actor`). Core actor resolution remains the authenticated tenant-B user. The identity endpoint asserts the exact envelope `{ tenantErpGuid: tenantBExpectedGuid, principalType: 'human', principalId: String(tenantBAdminUserId) }`; external-actor metadata is not promoted into that envelope.
- **Cross-tenant replay:** `test/integration/cross-module/master-plan-unification.test.js` verifies a real signed tenant-A `erp2` token against a separately configured receiver resolving tenant B. The fixture asserts the receiver GUID differs from the token's tenant GUID and the receiver returns HTTP 401 `TENANT_IDENTITY_MISMATCH`.
- **Descriptive slug change:** the same cross-module suite changes `activeSystemSlug` through the shared-identity context switch and asserts the descriptive claim changes while `tenantErpGuid`, `principalType` and `principalId` remain exactly equal. This is a descriptive context-slug change only. The Catalog `systems.slug` is a routing/storage key; no Catalog storage-slug rename operation is claimed or exercised.
- **Credential rotation:** the Catalog integration HTTP test rotates the credential, proves the new credential/token ID differs and the old credential is rejected, then asserts the exact identity envelope still contains the original tenant GUID and stable integration-record principal ID.

These tests establish exact expected-versus-actual identity values at the relevant boundaries. AC-05.2 was verified and merged in [PR #949](https://github.com/chrissherlock/entry/pull/949), commit `60df76f3be22983c26a311c247a92f4db1c600d7`; exact-head CI [#51942632358](https://github.com/chrissherlock/entry/actions/runs/51942632358) and full-suite profiling [#51942632372](https://github.com/chrissherlock/entry/actions/runs/51942632372) passed. They use disposable test fixtures and do not rename live Catalog systems or mutate live tenant identity.

## 12. Principal-class boundary matrix — #643 AC-05.3

Only two principal classes are supported by the shared tenant-bound identity envelope:

| Principal class | Envelope / eligibility | Required boundary behaviour | Evidence |
|---|---|---|---|
| Human session | `principalType: human`; `principalId` is the persisted tenant-local `users.id` returned by authenticated session resolution. | Accept a valid enabled tenant-local user; reject disabled, expired, missing-user and orphaned sessions. Caller identity values cannot replace the authenticated row ID. | Catalog HTTP cases in `test/integration/catalog/request-tracing-auth.test.js`; single-database human envelope cases in `test/integration/books/local-erp-identity.test.js`. |
| Managed integration bearer | `principalType: integration`; `principalId` is the persisted tenant-local `integrations.id` reached through the credential record, never the credential/token ID. | Accept an enabled integration in the resolved tenant; preserve its principal ID across credential rotation; reject missing, disabled and cross-tenant integration records. | Catalog HTTP cases in `test/integration/catalog/request-tracing-auth.test.js`; single-database managed-integration envelope cases in `test/integration/books/local-erp-identity.test.js`. |
| Generic service token | Not an eligible shared-envelope principal; authentication may label the credential `service_token`, but it has no typed `principalId`. | Do not issue a shared identity context token (HTTP 403 `TYPED_PRINCIPAL_REQUIRED`); deny Core membership before actor or membership resolution (HTTP 403 `CORE_PRINCIPAL_REQUIRED`). Token ID, name and owner metadata do not create principal identity. | `generic service tokens cannot obtain Core membership from token IDs, names or owner metadata` in `test/integration/catalog/request-tracing-auth.test.js`. Durable service-account identity and any future Core eligibility are owned by [#639](https://github.com/chrissherlock/entry). |
| Catalog Admin session | Separate Catalog platform authority; never a tenant ERP/Core principal and never receives the tenant identity envelope. | Reject at tenant identity-context and Core boundaries with HTTP 401 `CATALOG_ADMIN_NOT_TENANT_PRINCIPAL`, regardless of caller-supplied identity fields. Continue to use dedicated Catalog Admin authorisation for platform operations. | `Catalog Admin sessions cannot become tenant ERP or Core principals` in `test/integration/catalog/request-tracing-auth.test.js`. |

**Mode and evidence boundary:** Human and managed-integration positive envelopes are tested in both Catalog multi-database and single-database Books modes. The generic-service-token denial and Catalog Admin separation cases above exercise the Catalog/Core HTTP boundary; they do not claim new generic service-account support or a separate Catalog Admin authority model for single-database mode. The relevant existing integration tests passed in the merged #643 implementation's exact-head required CI [#51942632358](https://github.com/chrissherlock/entry/actions/runs/51942632358) and full-suite profiling [#51942632372](https://github.com/chrissherlock/entry/actions/runs/51942632372). The documentation-only AC-05.3 matrix was merged in [PR #950](https://github.com/chrissherlock/entry/pull/950); exact-head CI [#51943194982](https://github.com/chrissherlock/entry/actions/runs/51943194982) passed. PR #950 did not change tests or application code, so the full-suite profiling result remains the unchanged code/test head.


### 1.8 Future service-account principal — #639 contract (not enabled)

The service-account design is specified in [Service-account principal and credential contract](service-account-principal-contract.md). Its identity tuple is `{ tenantErpGuid, principalType: 'service_account', principalId }`, where the principal ID is the immutable tenant-local service-account record ID. API credential IDs, token hashes, prefixes, names and owner metadata remain credential/description fields and never become principal identity. One service account may have multiple independently revocable credentials; disabling the principal blocks all of them.

The #643 receiver foundation is complete for the currently supported human and integration types. Current shared-token receivers explicitly accept only `human` and `integration`; they do not yet accept or resolve `service_account`. Future enablement requires an explicit supported-type extension, tenant-local principal/status resolution, receiver-specific authorisation and negative tests. A valid signed token alone must never grant Core membership or downstream resource access. Until that implementation is separately approved and verified, generic service tokens remain denied at the Core boundary and service-account shared-token issuance is unavailable.


### 1.9 Core book-membership authority — #641 contract

The principal envelope identifies the authenticated actor; it does not grant access to a Core book. [The Core book-membership governance contract](core-book-membership-governance-contract.md) defines the separate exact-book grant, typed-principal binding, server-derived capabilities, maker-checker, owner succession, revocation and audit requirements. The typed persistence, bounded trusted provisioning and read-only exact-book lookup foundation is implemented under #956–#958; #955 records integrated legacy/principal-class/tenant-isolation/revocation assurance. A service-account principal remains a non-human actor under #639 and cannot administer its own membership. Legacy free-form membership actor IDs remain unresolved/denied until #640 provides evidence-based reconciliation. #635 owns route enforcement and replacement of the transitional actor-string consumer; the broader governed lifecycle remains unimplemented.


### 1.11 Core membership subject binding — #641

The authenticated envelope `{ tenantErpGuid, principalType, principalId }` identifies the actor; it does not authorise a Core book. A membership grant is bound to the composite subject **(exact Core book ID, tenantErpGuid, principalType, principalId)**. The server resolves the book's tenant and the principal independently and requires an exact tenant match before evaluating active membership. A username, email, token/credential ID, token name, caller-supplied actor string or Books ledger permission is never a substitute.

The supported current envelope types are human and integration. #639 defines the future `service_account` identity as an immutable tenant-local service-account record ID separate from credentials, but current shared-token receivers do not accept that type. Do not issue or enable service-account Core access until the separate #639 implementation and receiver work is accepted and verified.

Unknown, disabled, unsupported, malformed, wrong-tenant or ambiguous principals fail closed. Legacy `book_memberships.actor_id` strings remain unresolved and grant no access unless #640 establishes an independently evidenced, reviewed and approved mapping and a separately authorised implementation applies it. No fuzzy or descriptive-field matching is permitted.