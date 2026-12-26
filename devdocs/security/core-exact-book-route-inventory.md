# Core party and evidence route inventory

**Issue:** [#635 — Enforce server-side book authorization on Core party and evidence APIs](https://github.com/chrissherlock/entry/issues/635)  
**Source baseline:** `main` at `677a69c125312b19f3ccbd9eb80c415eab944974` (2026-12-26)  
**Audit scope:** HTTP route registration and controller-to-service paths for Core parties, party roles, payment rails and evidence. This is an inventory, not evidence that the required authorisation is implemented.

## Router mounting

- `src/controllers/index.js` mounts `createCoreRouter(deps)` on the API v1 router.
- `src/app.js` mounts that router under `/api/v1`.
- `src/controllers/core.js` registers the Core HTTP handlers.

## HTTP route inventory

| Method | Effective path | Operation | Controller / service path | Book selector | Idempotency |
|---|---|---|---|---|---|
| POST | `/api/v1/core/parties` | Create or update a party and attach supplied roles | `src/controllers/core.js` → `svc.parties.upsertParty()` | Request body `book_id` / `bookId` | Required; `core.party` scope |
| GET | `/api/v1/core/parties` | List parties, optionally filtered by role; response includes each party's roles and payment rails | `src/controllers/core.js` → `svc.parties.listParties()` → `getParty()` | Query `book_id` / `bookId` | None |
| POST | `/api/v1/core/evidence` | Register evidence document | `src/controllers/core.js` → `svc.referenceData.registerEvidenceDocument()` | Request body `book_id` / `bookId` | Required; `core.evidence` scope |
| GET | `/api/v1/core/evidence` | List evidence documents, optionally filtered by document category | `src/controllers/core.js` → `svc.referenceData.listEvidenceDocuments()` | Query `book_id` / `bookId` | None |

All four handlers use the Core router's `authMw`. That middleware calls the supplied `requireAuth` and rejects generic service tokens, but it does not perform exact-book membership or operation-capability authorisation.

## Resource-family details and negative route findings

### Parties and party roles

- There are exactly two party HTTP routes in the Core router: collection `POST` and collection `GET`.
- Party roles are accepted as the `roles` array on party upsert. They are returned as part of each party representation. There is no separate role collection/item HTTP route.
- No party item `GET`, `PUT`, `PATCH` or `DELETE` route is registered in `src/controllers/core.js`.
- The `GET` route calls `assertCoreBookTenant()`; the `POST` route calls the same helper before entering the idempotency executor. That helper compares a candidate ID with `req.system.slug` only when both are present and checks a foreign Catalog system slug. It is not exact-book membership and is not a complete target-book validation.

### Payment rails

- `src/models/core/parties.js` exposes internal service methods `addPartyPaymentRail()` and `verifyPartyPaymentRail()`; they write rows scoped by `book_id` and `party_id`.
- No HTTP route in `src/controllers/core.js` invokes either method. There is no separate payment-rail collection/item route, no HTTP add/verify endpoint and no HTTP delete/update endpoint.
- Payment rails are included in party representations through `getParty()`; therefore the party list route exposes payment-rail data and must be protected by the party read authorisation decision.
- Existing direct service tests exercise add and verify operations. Those tests are not alternate HTTP entry points.

### Evidence

- There are exactly two evidence HTTP routes: collection `POST` and collection `GET`.
- No evidence item `GET`, `PUT`, `PATCH`, `DELETE`, download or preview route is registered in `src/controllers/core.js`.
- `GET /api/v1/core/evidence` reads `book_id` directly from the query and passes it to `listEvidenceDocuments()`; unlike the party handlers, it does not call `assertCoreBookTenant()`.
- `POST /api/v1/core/evidence` calls `assertCoreBookTenant()` before entering the idempotency executor. This is only the legacy tenant-slug check, not exact-book membership/capability enforcement.

## Idempotency and replay paths

- Party upsert and evidence registration are the only in-scope HTTP operations that call `svc.idempotency.executeIdempotent()`.
- A replay is not a separate route. The same POST handler executes the scoped idempotency lookup and returns the stored response with `Idempotent-Replayed: true` for an identical payload; a different payload under the same key returns `422 IDEMPOTENCY_PAYLOAD_MISMATCH`.
- The idempotency key is scoped by book and operation (`core.party` or `core.evidence`). The controller currently resolves the book selector and enters the replay lookup without an exact-book membership/capability guard.
- There are no Core party/evidence queue, retry, replay or alternate HTTP handlers registered in this router. Any future alternate path must be added to this inventory and subjected to the same current-authority check.

## Source references

- `src/controllers/index.js` — mounts the Core router in the API v1 router.
- `src/app.js` — mounts the API v1 router under `/api/v1`.
- `src/controllers/core.js` — authentication wrapper, legacy tenant helper and party/evidence route handlers (especially the `/core/parties` and `/core/evidence` handlers).
- `src/models/core/parties.js` — party/role/payment-rail service operations and party representation composition.
- `src/models/core/reference-data.js` — evidence registration, individual lookup and list operations.
- `src/models/core/idempotency.js` — scoped idempotency lookup, replay and payload-mismatch behaviour.
- `test/integration/core/core-api-http.test.js` — HTTP party/evidence create paths and party idempotency replay.
- `test/integration/core/core-parties.test.js` — service-level role and payment-rail add/verify behaviour.
- `test/integration/core/core-reference-data.test.js` — service-level evidence registration and lookup/list behaviour.
- `test/integration/core/core-idempotency.test.js` — service-level idempotency replay and mismatch behaviour.

## Authorisation implementation obligations

1. Apply the trusted typed principal and exact Core book membership decision to both party routes and both evidence routes.
2. Protect payment-rail disclosure through the party read route; if HTTP mutation routes are added later, authorise the exact party's book and operation before invoking the service.
3. Place authorisation before idempotency lookup/replay as well as before the write handler, so revoked or absent authority cannot retrieve a stored response.
4. Resolve and validate the same Core book identifier used by the downstream service; do not equate Core book IDs with Books ledger IDs or infer a mapping.
5. Preserve a single non-enumerating denial policy for inaccessible and nonexistent target resources.

No code, schema, membership data or production records were changed by this inventory.
