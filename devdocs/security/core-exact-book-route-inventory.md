# Core party and evidence route authorisation inventory

**Issue:** [#635 — Enforce server-side book authorization on Core party and evidence APIs](https://github.com/chrissherlock/entry/issues/635)  
**Implementation baseline:** `main` at `e7cfcebaef11f3b69a98223ae9130a44646cd31b` (2026-12-27)  
**Source scope:** `src/app.js`, `src/controllers/index.js`, `src/controllers/core.js`, the typed lookup in `src/models/core/membership-lookup.js`, trusted identity binding in `src/app.js`, and the Core integration tests.  
**Status:** Runtime route enforcement merged in PR #966; production DATA_DIR wiring corrected in PR #972; denial/revocation/replay assurance completed in PR #973. Exact-head CI [run 51967146586](https://github.com/chrissherlock/entry/actions/runs/51967146586) passed all nine jobs on tested head `cd727e6bfd1c28a23da9ce0cb16bdd523b0c18d3`, merged to main as `e7cfcebaef11f3b69a98223ae9130a44646cd31b`.

## Durable Core database wiring

In Catalog-backed production mode, `createApp` passes the verified `catalog.dataDir` into the API dependency bundle; `createApiV1Router` passes it to `createCoreRouter`. The Core router therefore opens the shared `core.db` at `DATA_DIR/core.db`, rather than falling back to a process-local `:memory:` database. Direct single-database app callers may provide `coreDataDir`; an omitted directory retains the in-memory fallback for isolated/test use. The API router exposes an owned-storage shutdown hook and `app.closeAll()` closes the Core database before Catalog shutdown.

The production wiring regression is `test/integration/core/core-app-database-wiring.test.js`; router persistence across instances is covered by `test/integration/core/core-route-authorization.test.js`. These tests use isolated temporary directories and do not open or migrate a user's real DATA_DIR.

## Route-to-operation authority matrix

| Method | Effective path | Protected operation/data | Target book source | Required authority |
|---|---|---|---|---|
| POST | `/api/v1/core/parties` | Create/update party and supplied party roles | Body `book_id` / `bookId` | Active exact-book membership with persisted `canPrepare = true` |
| GET | `/api/v1/core/parties` | List parties, roles and embedded payment rails | Query `book_id` / `bookId` | Any active exact-book membership |
| POST | `/api/v1/core/evidence` | Register evidence | Body `book_id` / `bookId` | Active exact-book membership with persisted `canPrepare = true` |
| GET | `/api/v1/core/evidence` | List evidence documents | Query `book_id` / `bookId` | Any active exact-book membership |

Party roles are embedded in the party upsert/read operations; there is no separate party-role HTTP route. Payment-rail mutations remain service-only methods. Payment rails are returned by the party collection read and are protected by that route's exact-book read decision.

There are no party item routes, evidence item/download/preview routes, or separate HTTP payment-rail routes in the Core router. Party upsert and evidence registration are the only in-scope HTTP operations using `executeIdempotent()`.

## Trusted principal resolution

The authorising principal is exclusively `req.identityContext`, which is created by the trusted identity binder and validated by `isTrustedIdentityContext()` in `createCoreMembershipLookup()`.

The route resolver independently checks that the typed tuple still matches the authenticated request principal:
- Human: `req.user.id` is a positive safe integer, equals the trusted `principalId`, and `req.user.isDisabled === false`.
- Integration: the authenticated credential is marked as an integration service token, its `integrationId` equals the trusted `principalId`, and `integrationIsDisabled === false`.
- Generic service tokens and unsupported principal classes do not receive a Core membership decision.
- Body, query, header, actor, username, credential and role values cannot select or replace the authorising principal. Evidence uploader attribution is also derived from the authenticated request user; the body-supplied `uploaded_by_actor_id` is ignored.

The trusted tenant GUID must match the authenticated Catalog system GUID when `req.system` is present. The book-tenant resolver reads the target Core book's persisted `books.tenant_erp_guid`; the lookup then independently checks the persisted book row and compares its tenant binding with the trusted identity.

## Capability and disclosure rules

- Read routes require an active, effective, unambiguous membership for the exact tuple `(book_id, tenant_erp_guid, principal_type, principal_id)`. A read-only VIEWER/AUDITOR or integration membership can read only its granted book.
- Write routes require the persisted server-owned `canPrepare` capability. The route does not infer write authority from an ERP role, broad administrator status, creator metadata or a caller-supplied capability flag.
- OWNER bootstrap carries the persisted prepare capability; PREPARER grants carry `canPrepare`; VIEWER/AUDITOR and supported integration grants remain read-only.
- Membership is looked up on every request. There is no positive membership cache; a revocation, suspension, expiry, principal disablement or capability change is visible on the next request. HTTP request logging and request tracing retain request/trace correlation identifiers and denial status. Core denial trace events include only the route, method, required capability and internal reason code; they omit target book, tenant and principal identifiers. The caller receives only the uniform `CORE_BOOK_NOT_FOUND` response for inaccessible book outcomes.
- The existing Books ledger permission model and Books ledger IDs do not confer Core membership.

## Denial and replay ordering

All inaccessible target-book outcomes use the same HTTP 404 response (`CORE_BOOK_NOT_FOUND`), including nonexistent books, missing/inactive/ambiguous membership, tenant mismatch, unsupported principal and insufficient operation capability. This prevents the response from distinguishing an inaccessible book from a nonexistent one.

For both POST routes, the exact-book membership and capability decision runs before `executeIdempotent()`. A stored idempotent response is therefore not retrievable after membership revocation or capability loss. GET decisions run before the protected list service call.

## Executable coverage

`test/integration/core/core-route-authorization.test.js` covers:
- exact-book read success and wrong-book, cross-tenant, inactive, ambiguous and nonexistent-book denial with identical status/body and stable response headers across both GET routes;
- equivalent inaccessible-versus-nonexistent denial contracts for both POST routes, including content type and idempotent replay header disposition;
- caller-supplied actor spoofing denial and side-effect-free party/evidence write denial;
- read-only integration membership read access and write denial;
- party and evidence replay denial after membership revocation or loss of `canPrepare`, before stored responses are returned;
- next-request capability freshness: removing `canPrepare` denies both writes while retaining exact-book reads;
- missing, malformed/untrusted and unsupported typed identity contexts, disabled humans, generic service tokens and unresolved legacy memberships fail closed before protected service access;
- denial trace events retain safe internal reason codes and request correlation without recording book, tenant or principal identifiers or exposing them in caller responses.

This route suite complements, but does not replace, `core-membership-lookup.test.js` (typed membership data contract) and `core-membership-provisioning.test.js` (trusted bootstrap and bounded grant writer). Production DATA_DIR wiring and durable storage lifecycle are additionally exercised by `core-app-database-wiring.test.js` and the configured-directory persistence test.

## Explicit exclusions

No service-account receiver support, membership administration/lifecycle, invitation acceptance, independent approval, legacy actor reconciliation, Books-ledger mapping, cross-book discovery/disclosure, production membership data repair or production migration is introduced here. Future HTTP routes must be added to this inventory and use the same exact-book authority boundary before accessing the corresponding resource.
