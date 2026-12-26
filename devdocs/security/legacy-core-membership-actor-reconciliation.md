# Legacy Core membership actor inventory and reconciliation contract

**Status:** Source inventory and reconciliation contract for #640. #956 now implements the typed schema and alpha schema-shape migration; no production membership rows have been read, classified, mapped or changed.  
**Owner:** [#640 — Inventory and govern legacy Core membership actor identifiers](https://github.com/chrissherlock/entry/issues/640), under [#637](https://github.com/chrissherlock/entry/issues/637).  
**Consumers:** [#638](https://github.com/chrissherlock/entry/issues/638) canonical tenant-scoped principal identity; [#639](https://github.com/chrissherlock/entry/issues/639) service-account identity; [#641](https://github.com/chrissherlock/entry/issues/641) membership governance; [#636](https://github.com/chrissherlock/entry/issues/636) Core-book authority; [#635](https://github.com/chrissherlock/entry/issues/635) route enforcement.

## 1. Purpose and safety boundary

The existing `book_memberships.actor_id` column is free-form text. It predates the canonical tenant-scoped typed principal envelope `{ tenantErpGuid, principalType, principalId }`. A historical actor string is not proof of a human, integration, service account or system principal.

This document inventories the source-level writers, readers and fixtures and defines a conservative reconciliation protocol. It does **not** claim to enumerate production database rows, because no production database was opened or queried. The #956 schema migration preserves legacy actor strings as unresolved rows; it is not an actor reconciliation or production migration. Entry is alpha and no production membership migration or repair is authorised here.

## 2. Current source inventory

The repository code search on main (`2dfd3b49496135cb8fcd3d05ad1e528d7850ec51`) found the following authoritative source locations:

| Surface | Source | Observed behaviour | Reconciliation implication |
|---|---|---|---|
| Schema | `src/models/core/db.js` — Core schema v1 migration | `books.tenant_erp_guid` and typed membership fields (`tenant_erp_guid`, `principal_type`, `principal_id`, lifecycle status, effective bounds, version and capability-policy version) are added. Legacy `actor_id` remains nullable and isolated from typed subjects. | Legacy actor-only rows are preserved with `membership_status = 'UNRESOLVED'`; no typed mapping is inferred. This status excludes them from the new typed membership contract, but the legacy actor-string governance consumer is not removed by #956 and remains a known transitional authorization gap for #958/#635 to eliminate. |
| Writer | `src/models/core/governance.js` — `upsertMembership()` | Selects by `(book_id, actor_id, role_key)`; inserts the supplied actor string or updates capability/active flags in place. | One current application writer is identified. Updates do not provide a historical mapping/transition ledger. |
| Governance consumer | `src/models/core/governance.js` — `authorizeGovernanceContext()` | Resolves membership using book and actor string; profile-mode handling includes a PERSONAL_BOOK early-allow path. | The membership consumer must be replaced by trusted exact-book typed-principal resolution under separately scoped implementation. |
| HTTP/controller surface | `src/controllers/core.js` | Governance-context request path accepts `actor_id` and `maker_actor_id` request data and passes actor values into governance evaluation. No dedicated governed membership-administration route was found in the source audit recorded by #641. | Caller-supplied actor strings are not eligible reconciliation evidence or identity authority. |
| Service fixture | `test/integration/core/core-governance.test.js` | Calls `upsertMembership()` with fixture actors such as `alice` and `bob`. | Synthetic test values are fixtures only; they do not prove a real human identity. |
| HTTP fixture | `test/integration/core/core-api-http.test.js` | Seeds `usr_alice` directly through the governance service and exercises the governance endpoint with `actor_id` and `maker_actor_id` fields. | The `usr_` prefix is not a verified user-record mapping. |
| Authentication boundary test | `test/integration/catalog/request-tracing-auth.test.js` | Verifies generic service-token metadata and caller-supplied actor data cannot obtain Core membership. | Negative security coverage; it does not create legacy membership mappings. |
| Schema/migration tests | `test/integration/core/core-db-schema.test.js`; `test/integration/core/core-membership-schema-migration.test.js` | Verify Core schema v1, typed subject constraints, exact book/tenant foreign key, principal validation, role uniqueness, immutable subjects/terminal grants, revision increments, no-delete history protection, tenant immutability, legacy-row preservation, pre-migration backup, transactional rollback, newer-schema rejection and repeat-open idempotency. | Disposable SQLite fixtures only; no production data inventory or actor reconciliation. |
| Historical specification | `devdocs/2026-11-20-technical_specification_entry_core_foundation.md` and `devdocs/plans/completed/2026-12-12-technical_specification_entry_core_foundation.md` | Describe the earlier actor-string based membership lookup and PERSONAL_BOOK semantics. | Historical design context only; not authority to infer identities or preserve unsafe bypass behaviour. |

**Search boundary:** repository-wide code search for `book_memberships`, `upsertMembership`, `actor_id book membership`, `INSERT INTO book_memberships` and `actorId membership core` returned the locations above. This is a source inventory, not a claim about arbitrary user databases, external scripts, unindexed generated data or deployed records. Any later source changes must repeat the search at the implementation commit.

## 3. Actor-string classification rules

Classify a historical value only where independently verifiable evidence resolves it to one current, enabled, tenant-local principal record:

| Candidate class | Minimum acceptable evidence | Rejected shortcuts |
|---|---|---|
| Human | Authenticated tenant-local user record ID plus authoritative account/lifecycle evidence and book/tenant ownership checks. | Username, email, display name, `usr_` prefix, external-actor header or fixture naming. |
| Integration | Tenant-local integration record reached through an authoritative credential/registry relationship, with current enabled status. | Credential/token ID, token prefix/name, creator/owner field or inferred integration label. |
| Service account | Durable tenant-local service-account record and the accepted #639 typed-principal contract/implementation status. | Generic service-token ID, token metadata, service name or owner metadata. Current Core receivers do not support this type. |
| System / migration actor | Explicit, versioned system-principal registry and documented operation provenance, approved by the designated governance authority. | Strings such as `system`, `migration`, `admin` or other conventional names without registry evidence. |
| Synthetic/test | Traceable test fixture or disposable test database provenance. | Treating a fixture as a production mapping or using fixture values to infer real actors. |
| Unknown / malformed / orphaned / ambiguous | No unique independently evidenced current principal. Preserve as unresolved. | Fuzzy matching, best-effort selection, fallback to current operator or silent deletion. |

No actor string may be classified solely from its shape, prefix, semantic resemblance or apparent familiarity. A row with multiple plausible candidates remains unresolved and denied.

## 4. Governed mapping record

A future mapping proposal must be a separately persisted, reviewable record containing at least:

- immutable source membership ID and source book ID;
- original actor string preserved byte-for-byte;
- source tenant identity and database/generation provenance;
- proposed `tenantErpGuid`, `principalType` and `principalId`, or an explicit unresolved disposition;
- evidence references and the exact authoritative source records reviewed;
- proposer and independent reviewer/approver typed identities;
- decision, reason, effective timestamp and policy/contract version;
- immutable audit/event reference and mapping revision;
- duplicate/conflict/orphan checks and any superseding correction reference.

A mapping is not effective until the source and target tenant/book relationship is independently checked, the principal is active and unambiguous, and the required governance approval is recorded. The mapping does not itself grant access; a separately valid membership under #641 and route enforcement under #635 remain necessary.

## 5. Unresolved, duplicate and lifecycle handling

- Unknown, malformed, missing, orphaned, disabled, deleted, tombstoned or ambiguous principals remain unresolved and grant no access.
- A deleted/disabled principal is not silently rebound to a new record with the same username, email or display name.
- Duplicate actor strings across books are separate source memberships; no cross-book inference is permitted.
- Duplicate proposed mappings, conflicting active memberships and multiple candidate principals are reported as conflicts and require human review.
- A revoked or expired membership is never reactivated by identity reconciliation. A new grant requires the #641 lifecycle and approval rules.
- Original membership IDs, actor strings and audit history are retained. No destructive rewrite or history erasure is allowed.
- Test fixtures may be updated to use typed principal fixtures in a separately approved implementation, but fixture changes are not migration evidence.

## 6. Dry-run and implementation requirements

The #956 schema migration is deliberately separate from actor reconciliation: it preserves each existing actor string and membership ID, adds no proposed mapping, and marks the row `UNRESOLVED`. Any future #640 mapping descendant must first produce a read-only dry-run report with counts by classification, unresolved reason, duplicate/conflict class, tenant/book and proposed mapping. The report must not expose unnecessary personal data. It must be deterministic and reproducible against a pinned database snapshot/generation.

The #956 schema migration is transactional, creates a timestamped pre-migration backup for an existing on-disk Core database, preserves original membership fields and does not apply any actor mapping. The separate actor-mapping migration must remain additive and forward-repairable, preserve membership/audit history, reject stale source snapshots and make no authorisation decision from an unapproved proposal. Any mapping apply requires separate approval, verified backup, transaction/rollback plan, exact expected counts and post-migration invariant checks. No actor-mapping dry run or production operation was performed.

## 7. Required verification matrix

These are future implementation tests, not currently passing tests:

| Invariant | Required cases | Layer |
|---|---|---|
| Evidence-based classification | Unique human/integration/service-account record; unsupported or unregistered system actor; fixture provenance | Reconciliation service |
| Fail-closed ambiguity | Unknown, malformed, orphaned, disabled, tombstoned, duplicate and conflicting candidate | Service + database |
| Tenant/book binding | Wrong tenant, wrong book, duplicate actor strings across books, stale source generation | Service + database |
| No fuzzy matching | Same username/email/display name with different record IDs; prefix-like actor strings | Unit + service |
| History preservation | Original actor string and membership ID retained; no destructive rewrite | Migration integration |
| Governance | Independent proposer/reviewer, approval version, reason/evidence, append-only audit | Service + database |
| Dry-run safety | Stable counts, no writes, conflict reporting, redaction | CLI + database |
| Access boundary | Unresolved mappings deny; approved mapping still requires active exact-book membership/capability | Core HTTP |

## 8. Ownership and non-goals

- #638 owns the canonical tenant-scoped typed principal identity and trusted provenance.
- #639 owns durable service-account identity and credential separation; current generic service tokens remain denied at the Core boundary.
- #641 owns membership lifecycle, role/capability authority, maker-checker, owner succession, revocation and audit.
- #635 owns server-side exact-book route enforcement.
- #640 owns the source inventory and safe legacy mapping/reconciliation contract only.

This issue does not implement a mapping table, migration command, membership administration endpoint, actor-string rewrite, production data repair or service-account enablement. Those require separately scoped and approved implementation work.

## 9. Evidence and limitations

- Source inventory pinned to main commit `2dfd3b49496135cb8fcd3d05ad1e528d7850ec51`.
- Repository code-search queries and source locations are enumerated in section 2.
- Current runtime limitations and membership audit findings are cross-checked against [the #641 Core book-membership governance contract](core-book-membership-governance-contract.md).
- No production database, user database snapshot or real membership rows were opened. No local test command was run for this source/documentation audit.
