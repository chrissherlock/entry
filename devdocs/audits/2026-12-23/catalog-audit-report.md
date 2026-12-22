# Catalog audit subsystem — initial audit report

**Report date:** 23 December 2026  
**Repository:** [`chrissherlock/entry`](https://github.com/chrissherlock/entry)  
**Audit parent:** [#744 — Catalog subsystem audit — findings, evidence and remediation tracking](https://github.com/chrissherlock/entry/issues/744)  
**Audited branch:** `fix/672-catalog-path-containment`  
**Audited commit:** [`7620baea713a822bb18349e020e0b8c3320dd93e`](https://github.com/chrissherlock/entry/commit/7620baea713a822bb18349e020e0b8c3320dd93e)  
**Related PR:** [#675 — Catalog path containment](https://github.com/chrissherlock/entry/pull/675) — draft PR used as the source branch under review. **It is not a remediation PR for the audit findings below.**  
**Review status:** In progress; this is the initial checkpoint, not a declaration that the Catalog module is fully audited.

---

## 1. Executive summary

The Catalog audit subsystem has been reviewed in thirteen batches, covering **368 review areas**. The scope was kept to Catalog audit behaviour and its direct boundaries: event creation and integrity, authentication and session lifecycle, request instrumentation, Catalog-wide versus tenant-local audit data, migration, backup/restore, package workflows, and de-identified cloning.

The review produced or consolidated **28 open issue records (#715–#738 and #740–#743)**:

- **14 findings** concern event integrity, validation, querying, export, migration and request-outcome recording (#715–#728).
- **10 further findings** concern identity, bootstrap, session/authentication coverage, request context, data minimisation and cloning (#729–#738).
- **2 UI integration findings** concern misleading action-filter guidance and race-prone audit-list pagination (#740–#741).
- Related Catalog administrator lifecycle work is tracked in [#712](https://github.com/chrissherlock/entry/issues/712), which defines an auditable break-glass recovery path. Two adjacent audit records are also relevant: [#713](https://github.com/chrissherlock/entry/issues/713), a denied password-change audit event rolled back with its transaction, and [#714](https://github.com/chrissherlock/entry/issues/714), an optional enhancement for automated immutable off-host archival. #714 is not a defect in the documented current operating model and remains optional.

The review did **not** change application source or tests. No tests were run as part of these audit batches. The findings are therefore recorded for subsequent issue-driven implementation and validation; none should be interpreted as fixed.

### Main themes

1. **Integrity semantics:** the hash chain does not currently cover the database event ID, and verification has memory-scaling and event-version handling gaps.
2. **Event input and presentation:** invalid outcomes, timestamps, malformed JSON, sparse arrays and legacy payload conversion need stronger handling.
3. **Coverage at security boundaries:** some authentication, CSRF and rate-limit rejections occur before Catalog request instrumentation.
4. **Identity and lifecycle:** bootstrap paths, actor identity and opportunistic session cleanup do not consistently produce the required audit evidence.
5. **Data minimisation:** package promotion and de-identified clones can carry tenant/user information into places where it should not remain.
6. **Operational resilience:** export backpressure, migration scale and loss of response-finish events need attention.
7. **Audit operator interface:** the action-filter placeholder implies wildcard matching while the model performs exact matching; asynchronous pagination can duplicate or mix result pages (#740–#741).
8. **Trust boundary:** local hash chaining is tamper-evident, not protection against a sufficiently privileged operator who can rewrite the database and recompute the chain. Operator-managed immutable off-host archival is documented; automatic archival is a separate optional enhancement.

---

## 2. Scope, method and limitations

### 2.1 Scope

The audit focused on the **Catalog audit subsystem**, not a general audit of all Catalog functionality. Related Catalog workflows were inspected where they create, carry, omit or expose audit evidence. In particular, tenant cloning was inspected because the de-identification process copies a tenant database and its credentials/data into a new environment.

Reviewed source and documentation included, as applicable to each batch:

- `src/models/catalog/audit-events.js`
- `src/models/catalog/catalog.js`
- `src/models/catalog/deidentify.js`
- `src/models/catalog/migrate-to-catalog.js`
- `src/controllers/catalog.js`
- `src/controllers/auth.js`
- `src/controllers/tokens.js`
- relevant authentication, middleware and database setup paths, including `src/app.js` and `src/models/ledger/db.js`
- Catalog integration tests, including audit, token, cloning, package, pipeline, backup and restore coverage
- [ADR-0022 — Durable Catalog security audit events](../../docs/adr/0022-durable-catalog-security-audit-events.md)
- [Catalog audit operations guide](../../docs/operations/catalog-audit-guide.md)

The review used the exact branch and commit identified above. Findings were checked against existing issue records to avoid knowingly creating duplicates. Where a previously filed issue already covered the gap, the batch log references that issue instead of creating another.

### 2.2 Review method

For each review area, the audit considered:

- what event should be recorded and where the event is appended;
- whether event content is sufficient, stable and appropriately minimised;
- whether the event append is atomic with the state mutation;
- whether authentication/authorisation failures are recorded at the boundary where they occur;
- whether request context and actor identity are retained;
- whether pagination, export, verification and migration remain bounded and expose corruption honestly;
- whether tests exercise the relevant success, failure, rollback, concurrency and restart cases;
- whether ADRs and operational guidance match the implementation.

A finding was logged only where a concrete gap was supported by the inspected implementation. “No new defect confirmed” means no additional finding was established in that review pass; it is not a guarantee that the area is defect-free.


### 2.3 Audit dimensions applied

This is an audit of the Catalog audit subsystem, not a security-only review. Security is one important dimension, but the subsystem must also be assessed as an evidence-producing and investigation tool. The review therefore considers the following dimensions:

| Dimension | Application to the Catalog audit subsystem |
|---|---|
| **Security** | Authentication and authorisation boundaries, tampering, credential exposure and protection against unauthorised access. |
| **Completeness** | Whether material operations, denials, failures, rollbacks and lifecycle transitions produce appropriate audit evidence. |
| **Integrity** | Hash-chain semantics, event identity, ordering, corruption detection, migration preservation and verification. |
| **Accuracy** | Correct actor attribution, timestamps, outcomes, reason codes, target identity and event representation. |
| **Consistency** | Atomicity and semantic consistency across mutations, transactions, authentication, migration, export, backup/restore and cloning. |
| **Privacy** | Minimisation and scoping of tenant, personal and credential information in events, exports and de-identified environments. |
| **Availability and resilience** | Behaviour under request termination, database or process failure, slow clients, resource exhaustion and partial completion. |
| **Performance and scalability** | Bounded memory and work for queries, pagination, export, verification and legacy migration as history grows. |
| **Usability** | Whether administrators can filter, navigate, understand and export audit evidence without misleading controls or mixed/stale results. |
| **Accessibility** | Semantic presentation, status communication, keyboard interaction and accessible use of the audit interface. |
| **Operations and compliance** | Retention, archival, backup, restoration, monitoring, and the boundary between automated safeguards and operator responsibilities. |
| **Maintainability** | Event schema/version evolution, documented contracts, testability and consistency between implementation, ADRs and operational guidance. |

These dimensions are overlapping lenses, not mutually exclusive issue categories. Findings are logged against the concrete defect and may have multiple impacts. The current issue register includes usability, performance and resilience findings alongside security/privacy and integrity findings; that is intentional and within scope.


### 2.4 Limitations

- This is a source-and-test review, not a penetration test, production audit or independent cryptographic assessment.
- No runtime test suite was executed during the audit batches.
- The audit was performed against the branch snapshot stated above. Subsequent changes may alter the findings.
- Several issues are hardening, scalability or resilience findings; they do not all imply a demonstrated exploit or current data loss.
- Cross-database/filesystem atomicity limitations already documented in ADR-0022 were not duplicated as new audit issues unless a distinct audit-evidence defect was found.
- The Catalog module has **not** been declared fully reviewed. Further batches are expected and will be appended to this report.

---

## 3. Batch-by-batch review register

Every reviewed area is listed below, including areas where no new issue was raised. Issue references point to the detailed register in section 4.

### Batch 1 — eight areas

1. **Event schema and append-only enforcement** — reviewed structured event fields, SQLite append-only triggers and indexes. Ordinary SQL UPDATE/DELETE protections are present. The privileged database-owner limitation is documented.
2. **Append transaction and mutation atomicity** — reviewed writer participation in enclosing transactions and Catalog mutation wrappers. Bootstrap/first-run exceptions are tracked in [#730](https://github.com/chrissherlock/entry/issues/730).
3. **Hash-chain identity coverage** — event ID is omitted from the canonical hash payload and verifier reconstruction. Logged [#729](https://github.com/chrissherlock/entry/issues/729).
4. **Sensitive-data sanitisation and writer input** — reviewed recursive sanitisation and event fields. Existing API-key redaction and outcome validation gaps are [#715](https://github.com/chrissherlock/entry/issues/715) and [#717](https://github.com/chrissherlock/entry/issues/717); no additional current caller leaking a raw API key was established.
5. **Actor identity and attribution** — most administrator mutation events retain a username but omit the stable Catalog administrator ID. Logged [#731](https://github.com/chrissherlock/entry/issues/731).
6. **Query, filtering and pagination** — reviewed bounded pages, cursors, filters and ordering. Existing timestamp, malformed-details, query-plan and memory-scaling findings are [#720](https://github.com/chrissherlock/entry/issues/720), [#721](https://github.com/chrissherlock/entry/issues/721), [#724](https://github.com/chrissherlock/entry/issues/724) and [#719](https://github.com/chrissherlock/entry/issues/719).
7. **Export and request-outcome lifecycle** — reviewed route protection, no-store headers, NDJSON iteration, response completion and disconnect semantics. Existing gaps are [#718](https://github.com/chrissherlock/entry/issues/718) and [#728](https://github.com/chrissherlock/entry/issues/728).
8. **Legacy conversion and bootstrap coverage** — reviewed legacy conversion and administrator import/seeding. Existing conversion findings are [#723](https://github.com/chrissherlock/entry/issues/723), [#725](https://github.com/chrissherlock/entry/issues/725) and [#727](https://github.com/chrissherlock/entry/issues/727). Bootstrap event coverage and first-run atomicity were logged as [#730](https://github.com/chrissherlock/entry/issues/730).

**New findings:** #729, #730, #731.

### Batch 2 — eight areas

1. **Audit table schema and database constraints** — required fields, outcome CHECK constraint, event-hash uniqueness, indexes and append-only triggers reviewed. Event-ID omission remains #729.
2. **Append transaction and concurrent writers** — `BEGIN IMMEDIATE`, chain-head lookup, transaction participation and rollback reviewed. No new defect confirmed; appenders are serialised before reading the head.
3. **Request-context propagation and metadata** — AsyncLocalStorage context, request ID, source IP, user-agent, authentication method and early boundary events reviewed. No new defect confirmed in this pass; related redaction hardening remains #715.
4. **Audit API authentication and authorisation** — Catalog Admin session protection and inventory bearer-token separation reviewed. No new access-control defect confirmed.
5. **Catalog Admin session lifecycle** — login, logout, expiry, disablement, password-change invalidation and cleanup reviewed. Expired sessions can be silently purged during a later session creation. Logged [#732](https://github.com/chrissherlock/entry/issues/732).
6. **Administrator mutation transaction coverage** — create/update/disable/password-change methods and atomic wrapper reviewed. Existing issues #713 and #730 cover identified exceptions; no additional defect confirmed.
7. **Audit query and response handling** — cursor/limit/filter construction, no-store headers, list error handling and integrity responses reviewed. Existing #718, #720, #721 and #724 cover identified gaps.
8. **ADR and operational contract** — implementation compared with ADR-0022 and operations guide. The local-chain trust boundary and operator-managed archival model are accurately documented. Automatic archival remains optional enhancement [#714](https://github.com/chrissherlock/entry/issues/714).

**New finding:** #732.

### Batch 3 — 16 areas

1. **Event schema and database constraints** — required fields, outcome constraint, event-hash uniqueness, indexes and append-only triggers. No additional defect beyond #729.
2. **Append transaction semantics** — enclosing transaction and standalone `BEGIN IMMEDIATE` reviewed. No new defect confirmed.
3. **Hash payload identity** — event ID omitted from hash payload and verifier. Existing #729.
4. **Integrity verification** — full history materialised in memory and unknown event versions not rejected. Existing #719 and #722; #729 also affects identity integrity.
5. **Sensitive-data sanitisation** — API-key naming variants and sparse-array canonicalisation remain #715 and #726. No additional current raw-key leak established.
6. **Writer input validation** — unsupported outcomes default to success and timestamps are not validated. Existing #717 and #720.
7. **Search filters and pagination** — timestamp validation, malformed JSON presentation and query-plan scalability remain #720, #721 and #724.
8. **NDJSON export** — bounded page reads but no response-backpressure handling. Existing #718.
9. **HTTP request outcome middleware** — client-error reason mapping and close-before-finish handling. Existing #716 and #728.
10. **Catalog audit endpoint authorisation** — list/export/integrity protected by Catalog Admin session; inventory-only bearer scope cannot access them. No new defect confirmed.
11. **Catalog Admin authentication and setup request context** — login/logout/setup events are outside the middleware that supplies request ID, source IP and user-agent. Logged [#734](https://github.com/chrissherlock/entry/issues/734).
12. **Catalog Admin session lifecycle** — successful login/logout and observed expiry events exist; opportunistic purge remains #732.
13. **Bearer-token authentication failures** — valid-format tenant service token resolving to an existing system but rejected by tenant authentication can return 401 before Catalog request instrumentation. Logged [#733](https://github.com/chrissherlock/entry/issues/733).
14. **Inventory access auditing** — successful access, denied paths, last-used update and event transaction reviewed. No additional defect confirmed.
15. **Administrator mutation coverage and atomicity** — existing findings #713, #730 and #731 remain applicable; no additional distinct mutation defect confirmed.
16. **Legacy audit migration and documentation** — unbounded migration reads and non-object/malformed payload preservation remain #723, #725 and #727. ADR-0022/operations guide accurately describe the trust boundary and operator-managed archival.

**New findings:** #733, #734.

### Batch 4 — 16 areas

1. **CSRF rejection coverage** — global CSRF middleware can return 403 before Catalog router instrumentation, leaving no Catalog audit event. Logged [#735](https://github.com/chrissherlock/entry/issues/735).
2. **Inventory rate-limit rejection coverage** — inventory bearer rate limiter can return 429 before Catalog authentication/router instrumentation. Included in #735; remediation must avoid audit-write amplification.
3. **Middleware ordering** — CSRF, inventory rate limiting and multi-database bearer authentication run before generic Catalog request-outcome instrumentation. Existing #733 and #735 cover distinct paths.
4. **Request-tracing correlation** — request IDs are available before Catalog routing; auth/setup metadata gap remains #734.
5. **Source-IP and proxy boundary** — reviewed server-observed IP and trusted-proxy handling. No new defect confirmed.
6. **Catalog Admin login outcomes** — missing credentials, invalid credentials, disabled accounts and success have model-level events. Request metadata gap remains #734.
7. **Catalog Admin logout outcomes** — session deletion and logout event are transactionally coupled. Request metadata gap remains #734.
8. **First-run setup outcome** — event append occurs after setup transaction; existing #730 and #734.
9. **Catalog session cookie resolution** — observed expiry/disablement is logged; opportunistic purge remains #732.
10. **Invalid Catalog session cookies** — malformed/unresolved credentials fall through as unauthenticated and protected-route denial instrumentation applies. No new defect confirmed.
11. **Tenant bearer rejection branches** — invalid format, missing/archived system and thrown authentication paths reviewed; specific valid-format rejection gap remains #733.
12. **Catalog read-token lifecycle** — creation/revocation transactions and hashed credential storage reviewed. No new defect confirmed.
13. **Read-token expiry behaviour** — expired credentials rejected and access denied; no separate scheduled-expiry event is required by the reviewed contract. No new issue raised.
14. **Inventory last-used atomicity** — successful read updates last-used metadata and appends inventory event transactionally. No new defect confirmed.
15. **Audit API self-observation** — list/export/integrity access recorded post-response and visible in subsequent reads/exports. No new defect confirmed.
16. **ADR and operations-guide alignment** — documentation accurately describes intended coverage, but pre-router CSRF/rate-limit rejections are missing. Existing #735.

**New finding:** #735.

### Batch 5 — 16 areas

1. **Central event construction** — username-based event path omits stable actor IDs. Existing #731.
2. **Outcome classification** — action-name inference and invalid-outcome coercion reviewed. Existing #717; no separate issue.
3. **Event action and target naming** — reviewed action/target consistency. No additional concrete defect confirmed.
4. **Read-token creation** — raw secret returned once, hash stored, event records scope/expiry only. No new defect confirmed.
5. **Read-token revocation** — transactionally coupled and idempotent. No new defect confirmed.
6. **Read-token authentication** — format, ID, hash, scope, revocation and expiry checked; tenant-token denial gap remains #733.
7. **Inventory access evidence** — last-used update and success event share transaction; no new defect confirmed.
8. **Catalog Admin login event content** — outcomes represented without passwords/session tokens; request metadata gap #734.
9. **Catalog Admin session creation** — session and login event share transaction; purge gap #732.
10. **Catalog Admin logout** — session deletion and event share transaction; metadata gap #734.
11. **First-run setup event boundary** — account state commits before event append; #730 and #734.
12. **Global settings audit** — mutation/event transaction reviewed. No additional defect confirmed.
13. **Package creation/import evidence** — event records identity/checksum prefix, not full package payload. No new defect confirmed.
14. **Package promotion evidence** — raw `diff.sections` copied to Catalog-wide event, including arbitrary configuration before/after values and recurring-template lines. Logged [#736](https://github.com/chrissherlock/entry/issues/736).
15. **Tenant-local versus Catalog-wide audit boundary** — tenant-local audit may retain detailed configuration evidence; #736 concerns unnecessary duplication into cross-system Catalog audit.
16. **Backup/restore and cross-resource event semantics** — filesystem/database atomicity limitations already documented in ADR-0022; no additional audit-specific defect confirmed.

**New finding:** #736.

### Batch 6 — 16 areas

1. **Global Catalog settings mutation** — event records validated settings; no signing secret included. No new defect confirmed.
2. **Default-system changes** — set/clear operations emit distinct events. No new defect confirmed.
3. **System create/archive/restore/tutorial/environment changes** — corresponding mutation events reviewed. No new defect confirmed.
4. **System deletion ordering** — registry deletion and event are committed together; filesystem/module cleanup follows outside transaction. Existing documented cross-resource recovery limitation.
5. **Tutorial factory reset** — per-system events exist, but multi-system workflow is not one atomic operation. Existing lifecycle/recovery contract; no separate audit defect.
6. **Pipeline creation/deletion** — pipeline and stage association events reviewed. No new defect confirmed.
7. **Pipeline provisioning from scratch** — completion summary event reviewed; cross-resource limitations remain documented.
8. **Pipeline provisioning from existing systems** — source/target identifiers and clone mode recorded; no raw tenant records copied. No new defect confirmed.
9. **Structure-only system cloning** — successful clone event records source/environment/user-migration summary. No new defect confirmed.
10. **De-identified/full-unmasked cloning event distinction** — modes distinguished and aggregate summary used. No new defect confirmed in event payload itself.
11. **Backup creation** — event records size, attachment count and database types, not contents or attachment names. No new defect confirmed.
12. **Restore as a new system** — event records component counts/types and source name, not restored DB contents. No new defect confirmed.
13. **Restore over existing system** — overwrite mode and component metadata recorded; filesystem/database effects not transactionally atomic with Catalog event, as documented.
14. **Change-package export/import** — export covered by HTTP outcome instrumentation; import validates package integrity and records identity/checksum prefix. No new defect confirmed.
15. **Package preview and TEST verification** — preview read-only; verification updates package state and appends event. No new defect confirmed.
16. **Promotion data minimisation and tenant-local audit** — raw diff sections remain in Catalog-wide event. Existing #736.

**New findings:** none.

### Batch 7 — 32 areas

1. **Catalog database initialization and additive schema changes** — startup tables/columns and ERP module constraints reviewed. No new audit-specific defect confirmed.
2. **ERP system registration backfill** — missing ERP identifiers/modules repaired transactionally. No new audit-specific defect confirmed.
3. **Catalog settings reads** — package-signing secret and setup-token hash excluded from returned settings. No new defect confirmed.
4. **Catalog settings writes** — validated settings mutation and event append reviewed. No new defect confirmed.
5. **Legacy structured-audit conversion** — ID-ordered conversion is transactionally grouped with old-table removal. Existing #723, #725 and #727 cover scale/payload-preservation issues.
6. **Central Catalog event wrapper** — defaults and outcome handling reviewed. Existing #731 and #717.
7. **Audit context API** — async context propagation reviewed; auth/setup metadata gap remains #734.
8. **Catalog read-token creation** — high-entropy token generation, hash persistence and event transaction reviewed. No new defect confirmed.
9. **Catalog read-token listing** — raw tokens/hashes not returned. No new defect confirmed.
10. **Catalog read-token revocation** — revocation/event transaction reviewed; idempotency retained. No new defect confirmed.
11. **Catalog read-token authentication** — validation/scope/revocation/expiry reviewed; #733 remains.
12. **Inventory access recording** — last-used/event transaction reviewed; pre-router gaps remain #735.
13. **Catalog first-run setup state** — setup hash cleared with account creation, but event append remains after commit. Existing #730.
14. **Default Catalog Administrator seeding** — detailed bootstrap event absent. Existing #730.
15. **Catalog Admin login** — success/denial events exist; request metadata gap #734.
16. **Catalog Admin session creation and expiry** — opportunistic expired-session purge not separately recorded. Existing #732.
17. **Catalog Admin session lookup** — observed expired/revoked/disabled handling reviewed. No new defect confirmed.
18. **Catalog Admin logout** — session deletion/event transaction reviewed; metadata gap #734.
19. **Catalog Admin create/update/disable** — mutation events/atomicity reviewed; stable actor ID gap #731.
20. **Catalog Admin password change** — denied-event rollback issue remains #713; no separate finding.
21. **Package-signing secret initialisation** — secret excluded from settings API and settings audit details. No new defect confirmed.
22. **Default-system selection** — set/clear events reviewed. No new defect confirmed.
23. **System path metadata resolution** — Books, attachments and ERP paths pass through Catalog path validators. No new audit-specific defect confirmed.
24. **System context cache lifecycle** — LRU contexts closed before eviction; swallowed close errors noted as resource-management concern, not a new audit-event defect.
25. **System creation/registration** — success and module registration events reviewed. No new audit-specific defect confirmed.
26. **System module enablement/provisioning** — state changes and provisioning summaries reviewed. No new defect confirmed.
27. **Pipeline lifecycle/provisioning** — creation/deletion/provisioning events reviewed; cross-resource recovery limitations documented.
28. **Structure-only cloning** — target DB built from configuration snapshot and clone summary event recorded. No new defect confirmed.
29. **De-identified cloning — tenant API credentials** — de-identification removes sessions but leaves copied `api_tokens`; a source bearer credential can remain valid against the clone. Logged [#737](https://github.com/chrissherlock/entry/issues/737).
30. **De-identified cloning — user identity** — personal-name fields are pseudonymised but `users.username` is unchanged; identifying usernames can survive. Logged [#738](https://github.com/chrissherlock/entry/issues/738).
31. **Full-unmasked clone credential handling** — sessions and API tokens are removed; user selection/password policy and explicit unmasked audit reviewed. No additional defect confirmed.
32. **Backup, restore and package promotion audit payloads** — backup/restore metadata reviewed; promotion payload issue remains #736.

**New findings:** #737 and #738.

---

### Batch 8 — 32 areas: Security Audit UI and API integration

This batch extended the review from the event-store/model paths into the operator-facing Security Audit panel, its asynchronous list state, the HTTP endpoints it consumes, and consistency between UI, API, ADR and operations guidance.

1. **Security Audit tab and panel structure** — the panel is part of the Catalog administration page and has a labelled tab/tabpanel relationship. No new defect confirmed.
2. **Catalog administrator access boundary** — list, export and integrity routes use `requireCatalogAuth`; the inventory-only read token does not grant audit access. No new defect confirmed.
3. **Initial audit-list loading** — selecting the Audit tab requests the first page and resets the cursor. No new defect confirmed.
4. **Actor filter control** — the UI serialises the entered actor value and the model performs a bounded substring search. No new functional defect; the existing query-plan/scalability concern remains #724.
5. **Action filter guidance and matching semantics** — the UI placeholder says `catalog.*`, but the model uses exact equality (`action = ?`). An administrator following the placeholder receives no events for the Catalog action family. Logged [#740](https://github.com/chrissherlock/entry/issues/740).
6. **Outcome filter** — the select values match the supported success/denied/failure outcomes and the model rejects unsupported values. No new defect confirmed.
7. **Date-range filter exposure** — the API supports `from` and `to`, but the current UI has no date/time controls. The operations guide describes actor/action/outcome filtering in the UI and documents date filters at the API level; this is recorded as a usability enhancement opportunity, not a defect against the stated UI contract.
8. **Page-size behaviour** — the UI requests 100 events and the model caps API pages at 500. No new defect confirmed.
9. **Fresh-search cursor reset** — a new search clears the prior cursor before requesting the first page. No new defect confirmed.
10. **Older-page cursor propagation** — the next cursor returned by the API is used for subsequent pages. No new defect confirmed in the sequential path.
11. **Duplicate older-page requests** — the “Load older events” button remains enabled while a request is pending; rapid repeated clicks can submit the same cursor more than once and append duplicate rows. Logged [#741](https://github.com/chrissherlock/entry/issues/741).
12. **Stale older-page response after filter change** — a pending older-page request is not invalidated when a fresh search resets the filter set; its later response can append results from the previous query and overwrite the current cursor. Included in #741.
13. **List request error handling** — failed initial loads show a bounded error message; failed older-page loads retain the already displayed rows. No new defect confirmed.
14. **Empty result state** — an empty page displays an explicit no-matching-events message. No new defect confirmed.
15. **Loading and status announcements** — the status region uses `role="status"` and reports the returned event count. No new defect confirmed.
16. **Event timestamp presentation** — event times are formatted through the configured Catalog timezone/locale helper. No new defect confirmed.
17. **Actor and authentication-method presentation** — actor and auth method are separately displayed; values are HTML-escaped. No new defect confirmed.
18. **Action presentation** — action values are rendered as escaped code text; action-filter placeholder mismatch is #740.
19. **Target presentation** — target type and target ID are combined for display and escaped. No new defect confirmed.
20. **Outcome and reason presentation** — outcome and reason code are displayed separately; no new defect confirmed.
21. **Request correlation display** — request ID is displayed in the table and escaped. No new defect confirmed.
22. **Event details disclosure** — source IP, user-agent, reason code and structured details are placed in a native `details/summary` disclosure. No new defect confirmed.
23. **Untrusted-value HTML escaping** — actor, auth method, action, target, reason, request ID, source IP, user-agent and JSON details pass through `escapeHtml` before HTML insertion. No XSS issue established in this rendering path.
24. **Table semantics** — the event list uses a table with column headers and a native disclosure for per-row detail. No separate accessibility defect confirmed in this focused pass.
25. **Integrity verification access** — the integrity endpoint requires Catalog Admin authentication. No new defect confirmed.
26. **Integrity result presentation** — the UI distinguishes valid chain from a reported failing event and displays the verified event count/head hash on success. No new defect confirmed.
27. **Integrity verification timing/snapshot semantics** — the verifier's full-history memory use and lack of explicit snapshot handling remain covered by #719; event-version and event-ID integrity semantics remain #722/#729. No duplicate issue raised.
28. **Export filter propagation** — the export control serialises the same actor/action/outcome filter values as the on-screen query. No new defect confirmed; action matching semantics remain #740.
29. **Export response headers** — the endpoint sets no-store, NDJSON content type and a fixed safe attachment filename. No new defect confirmed.
30. **NDJSON record representation** — each event is emitted as one JSON object per line, preserving the structured event fields. No new defect confirmed.
31. **Export stream lifecycle** — ignored write backpressure remains #718; premature client disconnect/close without a completed response event remains #728. No duplicate findings raised.
32. **UI/API/documentation consistency** — the operations guide describes the UI's actor/action/outcome filters and the API's additional date filters; ADR-0022 documents the privileged access and archival boundary. The action placeholder discrepancy is #740; date-range controls are noted as an enhancement opportunity.

**New findings:** [#740](https://github.com/chrissherlock/entry/issues/740) and [#741](https://github.com/chrissherlock/entry/issues/741).

**Enhancement note:** consider exposing the API's `from`/`to` filters in the Security Audit UI. No issue was opened because the current operator guide does not promise date-range controls in the UI.

No application source or tests were changed and no tests were run in this audit batch.

---

### Batch 9 — 32 areas: operational lifecycle, migration and recovery semantics

This batch followed the audit evidence beyond the UI/API surface into Catalog lifecycle workflows, legacy migration, backup/restore, package promotion, and the operational handling of audit evidence. Review remained limited to the Catalog audit subsystem and direct workflows that create or preserve its evidence.

1. **Tenant backup versus Catalog audit-store boundary** — `backupSystemDatabase()` snapshots a tenant Books database and related ERP/module data, not the Catalog database. The separation is consistent with the dedicated Catalog audit store; no defect confirmed.
2. **Backup event timing** — the `system.backup` event is appended after the ZIP is assembled. Failures before that point are visible through the HTTP request outcome path when invoked over the API; no additional model-level defect established.
3. **Backup event data minimisation** — the event records size, attachment count and included module/database identifiers, not tenant transaction contents. No new finding.
4. **Backup audit persistence** — the event is stored in the Catalog database and is not embedded in the tenant backup archive. This preserves the distinct trust boundary; no new finding.
5. **Restore preflight and validation** — archive parsing, path validation, manifest and database metadata checks precede writes. Existing path-hardening work is outside this audit's new finding scope; no additional audit defect confirmed.
6. **Restore-overwrite event ordering** — the success event is appended after Books, attachments and satellite databases are replaced. The known cross-resource crash/failure boundary is explicitly documented by ADR-0022; no duplicate issue raised.
7. **Restore-as-new event ordering** — registration and external database/file writes precede the success event. The same documented cross-resource recovery limitation applies; no separate issue raised in this pass.
8. **Restore failure cleanup** — the new-system catch path removes the new Books database and system directory, while the workflow's multi-resource recovery remains a documented design limitation. No independently actionable audit defect beyond that contract was established.
9. **Pre-restore safety copy evidence** — overwrite mode creates a pre-restore Books DB backup before replacement; the completion event does not claim that this makes the entire multi-database restore atomic. No new finding.
10. **Restore event content** — event records restored attachment/ERP/module counts and source name rather than restored tenant records. No new data-minimisation defect.
11. **Promotion pre-change backup** — promotion creates a target-system backup before applying configuration. Audit payload data minimisation remains covered by #736; no duplicate.
12. **Promotion completion event** — promotion status/history and Catalog event are written after the cross-database application. ADR-0022 explicitly disclaims cross-resource atomicity; no new finding.
13. **Promotion history versus audit stream** — promotion history is operational workflow state, while the append-only Catalog audit stream is the evidence source. No conflicting source-of-truth claim found.
14. **Package create/import/verify event sequence** — create, import and TEST verification have distinct events and lifecycle states. No additional event omission confirmed in this pass.
15. **Promotion detail exposure** — `diff.sections` can carry tenant configuration values into Catalog-wide audit details. Existing #736 covers this.
16. **Legacy migration snapshot** — migration takes a SQLite-consistent online snapshot before schema work on its private copy. No additional Catalog audit-specific defect confirmed.
17. **Legacy migration marker and restart gate** — durable in-progress/completed marker prevents normal startup from treating an incomplete migration as complete. Migration audit coverage/bootstrap event gaps remain #730.
18. **Legacy administrator import** — imported administrator identities are seeded without a dedicated structured bootstrap event. Existing #730.
19. **Legacy audit-table conversion transaction** — conversion and legacy table removal are grouped transactionally. Scale and payload preservation issues remain #723, #725 and #727.
20. **Legacy event outcome mapping** — migrated outcome is inferred from action-name text rather than preserved from a typed legacy outcome field. The old schema has no explicit outcome column; no separate defect established beyond writer/legacy-data validation concerns already tracked in #717 and #720.
21. **Legacy event timestamp preservation** — source timestamps are carried into the new stream; timestamp validation/normalisation remains #720.
22. **Legacy event actor/target mapping** — actor, target slug/label and migration source ID are represented; legacy records cannot provide stable Catalog user IDs. No new finding beyond #731's current actor-ID coverage concern.
23. **Catalog audit export and archive workflow** — the guide requires complete NDJSON export to independently controlled immutable storage. Current operator-managed model matches the documented contract; automated archival remains optional #714.
24. **Archive verification evidence** — the operations guide instructs operators to preserve event count, chain head, integrity result, export timestamp and operator identity with the archive. No new finding.
25. **Retention policy** — live events are retained indefinitely and normal UPDATE/DELETE are blocked. The policy is explicit and does not imply legal/regulatory compliance for every deployment; no defect confirmed.
26. **Restore and chain continuity guidance** — the guide instructs operators to verify integrity after restore/archive operations. It does not claim the tenant-system ZIP is a backup of the Catalog audit database. No new finding.
27. **Audit failure handling in post-response middleware** — request-outcome append errors are caught and logged after response completion. The best-effort boundary is documented; premature response termination remains #728. No duplicate finding.
28. **Audit access event timing** — list/export/integrity access is recorded on response `finish`, so the current access event appears in a subsequent query/export. This is documented and consistent with the implementation; #728 covers premature close.
29. **Request metadata and actor context** — Catalog route events receive request ID, server-observed IP, user-agent and inferred authentication method. Login/setup event context gaps remain #734.
30. **Cross-resource lifecycle contract** — ADR-0022 accurately distinguishes Catalog SQLite atomicity from filesystem and tenant/module DB effects. Deletion/reset lifecycle design is separately tracked by #655 and its children #656/#657.
31. **Failure-injection coverage** — reviewed the Catalog audit append rollback, read-token, settings, session, backup/restore, cloning and lifecycle test coverage. Existing tests cover selected success/rollback cases but do not prove restart-safe cross-resource recovery; that is an explicit deferred design requirement, not a newly isolated defect in this batch.
32. **Documentation consistency** — ADR-0022, the operations guide and current implementation consistently describe append-only local tamper evidence, operator-managed off-host archival, post-response best-effort instrumentation and cross-resource limitations. No additional documentation contradiction confirmed.

**Existing issues referenced:** #713, #714, #715–#717, #720, #723, #725, #727–#728, #730–#731, #734, #736, #655–#657, #740–#741.

**New findings:** none. The inspected cross-resource lifecycle limitations are already documented in ADR-0022 and are being decomposed through the existing Catalog deletion lifecycle work (#655–#657); no duplicate issue was opened.

No application source or tests were changed and no tests were run in this audit batch.

---

### Batch 10 — 32 areas: application authentication boundary, request instrumentation and test evidence

This batch traced the Catalog audit boundary through the application-level middleware that runs before the Catalog router, then checked the route instrumentation, API response semantics and relevant integration/browser test evidence. The focus was on whether request identity, denials and outcomes survive the full HTTP lifecycle and whether existing gaps were already tracked.

1. **Request ID creation and response correlation** — request IDs are generated before Catalog routing, returned in `X-Request-Id`, and reused by route-level audit context. No new defect confirmed.
2. **Request-tracing middleware placement** — tracing is installed before Catalog authentication and routing, so early failures can still have request traces even when the structured audit event is missing. This distinction is documented; no new finding.
3. **Optional durable trace-store configuration** — Catalog can disable the trace store for tests; trace persistence is separate from the structured Catalog audit event store. No conflation or new audit defect confirmed.
4. **Trusted-proxy configuration and source IP** — proxy trust defaults to false and can be explicitly configured; Catalog audit context uses Express's resolved IP. No new source-IP defect established.
5. **Security-header middleware ordering** — security headers are installed before the Catalog API path. No audit-specific issue confirmed.
6. **JSON parser boundary** — request body parsing precedes Catalog authentication, with selected large/file-upload routes exempted. No new Catalog audit defect confirmed in this pass.
7. **CSRF rejection before Catalog router** — mutating cookie-authenticated requests can be rejected before the Catalog router's request-outcome listener. Existing [#735](https://github.com/chrissherlock/entry/issues/735) covers this boundary.
8. **Inventory bearer rate-limit rejection** — the inventory limiter runs before Catalog route instrumentation and can return 429 without a structured Catalog event. Existing #735; no duplicate.
9. **Catalog inventory bearer recognition** — the `catinv_` path is scoped to the inventory endpoint, with `Cache-Control: no-store`; it does not grant audit API access. No new defect.
10. **Invalid Catalog inventory bearer handling** — invalid/expired/revoked Catalog tokens append a denial event before returning 401. No new finding.
11. **Malformed bearer format on Catalog routes** — malformed bearer credentials are represented as unverified principals and logged at the application authentication boundary. No new finding.
12. **Unknown or archived tenant-token system** — syntactically valid tenant tokens referring to unavailable/archived systems produce a Catalog authentication denial event. No new finding.
13. **Tenant-token rejection for an existing system** — invalid/expired/revoked tenant service credentials on ordinary Catalog routes can return 401 without the general Catalog denial event. Existing [#733](https://github.com/chrissherlock/entry/issues/733) covers this.
14. **Tenant-token authentication exception path** — authentication exceptions are caught and mapped to 401; Catalog route denials are logged for the covered branch. Existing #733 remains the specific omission.
15. **Non-Catalog tenant bearer authentication** — ordinary tenant API token failures outside Catalog routes do not write Catalog-wide audit events. This is an intentional boundary; no Catalog audit defect established.
16. **Catalog-scoped cookie parsing** — Catalog cookies are distinguished from tenant/system cookies before session resolution. No new defect.
17. **Invalid Catalog session cookie handling** — unresolved or invalid Catalog sessions continue as unauthenticated requests and are denied by Catalog route authentication; the router instrumentation records the denial. No new defect.
18. **Observed session expiry and disablement** — lookup-time expiry/disablement events are distinct from opportunistic deletion of old sessions during later session creation. Existing #732 covers the latter; no duplicate.
19. **Catalog Administrator route authentication** — read-token and audit endpoints require Catalog Admin authentication; inventory bearer credentials cannot access them. No new access-control finding.
20. **Inventory route authentication modes** — Catalog Admin and scoped inventory bearer paths are separated; successful inventory access is recorded before returning the inventory projection. No new defect.
21. **Audit request context propagation** — AsyncLocalStorage context supplies request ID, source IP, user-agent and authentication method to route-level events. Login/setup context omissions remain #734.
22. **Route-level action classification** — inventory, audit-events, read-token and generic resource requests receive distinct action families. No new defect beyond existing outcome/filter semantics.
23. **Route-level outcome classification** — only 401/403 map to denied; other 4xx responses are currently mapped to failure with `HTTP_SERVER_ERROR`. Existing [#716](https://github.com/chrissherlock/entry/issues/716) covers inaccurate reason classification.
24. **Route target construction** — target uses the route path rather than the full query string, while audit search filters are separately recorded. No new query-string disclosure issue confirmed.
25. **Response-finish listener semantics** — structured route outcome is appended on `finish`; early close without finish can omit evidence. Existing [#728](https://github.com/chrissherlock/entry/issues/728).
26. **Post-response audit append failure handling** — append exceptions are caught and written to process stderr without altering the completed HTTP response. This matches the documented best-effort boundary; durable alerting/metrics would be an operational enhancement, not a proven defect against the current contract.
27. **Audit list invalid-filter response** — malformed filter input returns a 400 response; route instrumentation records the completed request where the response finishes. Existing timestamp/filter validation remains #720.
28. **NDJSON export iteration** — export follows the descending ID cursor in bounded 500-row pages. Existing response backpressure issue #718 and premature-close issue #728 remain.
29. **NDJSON export failure after headers** — once streaming has begun, errors destroy the response rather than attempting to send a second JSON body. No new defect confirmed.
30. **Integrity endpoint response** — verifier result is returned with no-store headers behind Catalog Admin authentication. Existing full-history memory, version and event-ID semantics remain #719, #722 and #729.
31. **Integration-test evidence** — reviewed append-only/hash-chain, redaction, pagination, tamper detection, transaction rollback, HTTP access/export, admin-session and token/settings rollback tests. Existing gaps are tracked; no new test-only issue established.
32. **Browser and test-inventory cross-check** — browser fixtures exercise inventory/audit access separation and secret non-disclosure; the test-suite inventory identifies the relevant rollback and authentication suites. No additional mismatch confirmed.

**Existing issues referenced:** #716, #718–#720, #722, #728–#729, #732–#735. #735 covers pre-router CSRF/rate-limit rejection; #733 covers tenant-token rejection on ordinary Catalog routes; #734 covers login/setup request metadata.

**New findings:** none. A possible enhancement for durable alerting/metrics when post-response audit appends fail was considered, but the current ADR and operations guide explicitly define this instrumentation as best-effort after the response has completed. No defect was opened without a stronger contract or concrete operational failure mode.

No application source or tests were changed and no tests were run in this audit batch.

---

### Batch 11 — 32 areas: Catalog mutation atomicity, administrator lifecycle and audit API consumers

This batch reviewed the Catalog model's mutation wrappers and the related test evidence, then traced administrator/session and read-token lifecycle events through the structured audit store and its HTTP consumers. It also checked which cross-database operations are deliberately excluded from the Catalog-only transaction wrapper.

1. **Catalog transaction primitive** — `withCatalogTransaction()` uses `BEGIN IMMEDIATE`, commits the callback result and rolls back on failure. No new defect confirmed.
2. **Structured append inside an existing transaction** — `audit-events.js` detects `db.isTransaction` and appends without opening a nested transaction, preserving caller atomicity. No new finding.
3. **Standalone audit append transaction** — when no transaction exists, `record()` owns its immediate transaction and rolls back failed inserts. No new defect.
4. **Catalog mutation wrapper inventory** — settings, administrator CRUD/password changes, default-system, module state, archive/tutorial/environment/pipeline, pipeline CRUD and package metadata methods are wrapped.
5. **Mutation wrapper completeness check** — wrapper construction throws if a named operation is absent; the reviewed list contains the methods it names. No stale wrapper entry found.
6. **Settings update rollback** — existing `catalog-settings-audit-rollback.test.js` injects an append failure and proves the settings value is unchanged.
7. **Administrator create rollback** — existing `catalog-admin-audit-rollback.test.js` injects a `catalog.admin_create` append failure and proves the administrator row is not retained.
8. **Administrator enable/disable atomicity** — both state mutation and event run under the wrapper transaction. Session deletion on disable is in the same Catalog DB transaction. No new finding.
9. **Administrator profile update atomicity** — username/display-name/disable/password changes and their event are wrapped together. No new finding.
10. **Administrator password change atomicity** — password hash update, session revocation and audit append share the wrapper transaction. No new finding.
11. **Administrator actor attribution** — the model-level helper still writes username-only actors for these mutation events; stable actor IDs are already covered by #731.
12. **First-run setup exception** — `completeFirstRunSetup()` is not in the wrapper list and commits before its event; already covered by #730.
13. **Administrator login success** — session creation and authentication-success event are in one explicit transaction. No new defect.
14. **Administrator login denials** — missing, invalid and disabled credentials emit structured denial events before throwing. Request metadata omissions remain #734.
15. **Session lookup expiry/disablement** — removal of the presented session and its event share a transaction. No new defect.
16. **Opportunistic expired-session purge** — bulk deletion during session creation does not emit per-session expiry events; already covered by #732.
17. **Administrator logout** — session deletion and logout event share a transaction; absent/unknown session is a no-op. No new finding.
18. **Read-token creation** — token row and creation event share a transaction; raw token is returned once and not included in event details. No new defect.
19. **Read-token revocation** — explicit transaction encloses revocation and event append; audit failure rolls back the revocation. Existing rollback test covers it.
20. **Repeated read-token revocation** — already-revoked credentials do not produce duplicate revocation events. No new defect confirmed.
21. **Read-token last-used update** — successful inventory access updates last-used metadata and appends the access event in one transaction. No new finding.
22. **Inventory access denial** — denied access events are committed through the same model transaction; HTTP tests cover tenant, anonymous and invalid bearer cases.
23. **Credential scope enforcement** — authentication accepts only the fixed `catalog.systems.read` scope and does not grant audit or mutation routes. Existing ADR-0021 and HTTP tests agree.
24. **Inventory response data minimisation** — HTTP test asserts the inventory projection omits internal filenames and storage paths. No new defect.
25. **Audit list API access boundary** — list endpoint requires Catalog Admin authentication, returns no-store data and records route access after response completion. Existing #728 covers premature close.
26. **Audit list filters and cursor** — model validates cursor/outcome and applies bounded page size; action wildcard mismatch and stale UI pagination remain #740/#741.
27. **NDJSON export paging** — endpoint streams bounded 500-row pages and retains filters; backpressure remains #718.
28. **NDJSON export secret non-disclosure** — HTTP tests assert the issued bearer secret is absent from export content. No new defect.
29. **Integrity API boundary** — verifier endpoint is Catalog-admin-only and no-store; full-history memory, event-version and event-ID issues remain #719/#722/#729.
30. **Catalog-only atomic mutation boundary** — comments and wrapper list explicitly exclude cross-database/filesystem workflows pending durable multi-resource recovery. This matches ADR-0022; no new finding.
31. **System creation and provisioning events** — system creation, optional module changes and provisioning can span tenant/module DB and filesystem work before Catalog events; these are within the documented cross-resource boundary, not safely fixable by merely adding the Catalog-only wrapper.
32. **Deletion and restore lifecycle event consumers** — ordinary delete, tutorial reset and restore workflows retain the already documented transaction/recovery limitations tracked by #655–#657 and related children; no duplicate finding.

**Existing issues referenced:** #718–#720, #722, #728–#732, #734, #740–#741, #655–#657, #730–#731. Related design context: ADR-0021 and ADR-0022.

**New findings:** none. The review confirmed that Catalog-local mutations are generally wrapped with their audit append; the known bootstrap exception (#730), actor identity gap (#731), session-purge omission (#732), and cross-resource lifecycle limitations (#655–#657) are already tracked. No additional independently actionable defect was established.

No application source or tests were changed and no tests were run in this audit batch.

---

### Batch 12 — 64 areas: event producers, route coverage, cross-resource workflows and operator evidence

This batch reviewed 64 additional areas across the Catalog audit event writer, controller instrumentation, administrator/session paths, system and pipeline lifecycle, cloning/de-identification, package workflows, backup/restore, migration, operator guidance and their corresponding tests.

1. Audit schema columns, constraints and indexes — checked actor, action, outcome, request metadata, details, timestamps and hash fields.
2. Append-only triggers — confirmed ordinary UPDATE/DELETE are blocked; privileged DB-owner limitations remain documented.
3. Canonical payload construction — checked field inclusion and stable key ordering; event-ID omission remains #729.
4. Sensitive-key redaction — recursive handling checked; API-key spelling variants remain #715.
5. Free-form string redaction — bearer/token patterns checked; no separate new leak demonstrated.
6. Detail depth/entry/array limits — bounded sanitisation confirmed; sparse-array canonicalisation remains #726.
7. Detail scalar handling — checked strings, numbers, booleans, null and non-object payload semantics; legacy shape preservation remains #725.
8. Event version write/read contract — writer emits v1; unsupported stored versions remain #722.
9. Outcome normalisation — unsupported values still default to success; #717.
10. Timestamp acceptance and ordering — arbitrary supplied timestamp and lexical range filters remain #720.
11. Chain-head lookup and serialised append — immediate transaction path confirmed; no new concurrency defect beyond existing integrity findings.
12. Standalone append rollback — writer transaction and error propagation checked.
13. Enclosing transaction participation — append correctly joins existing transaction; rollback test exists.
14. List cursor validation — positive safe integer required; deterministic cursor tests exist.
15. List page bounds — page size capped at 500; no additional bound defect.
16. Actor filter — bounded substring filter; query/index performance issue remains #724.
17. Action filter — exact matching behaviour remains documented in #740.
18. Outcome filter — supported values validated; no new issue.
19. Time filters — malformed/reversed values remain #720.
20. Details parsing — malformed JSON hidden as empty object on list; #721.
21. Integrity scan — whole-history materialisation remains #719.
22. Integrity payload version dispatch — #722.
23. Hash-chain event identity — event ID not part of payload; #729.
24. Chain row ordering — ascending ID traversal checked; no additional ordering finding.
25. Context propagation — AsyncLocalStorage request context checked against controller middleware.
26. Context field redaction — request metadata is length-bounded/redacted; no new confirmed disclosure.
27. Route outcome event actor resolution — Catalog admin, inventory token, tenant user and anonymous labels checked.
28. Route outcome classification — generic failure reason classification remains #716.
29. Route action classification — inventory, audit, read-token and generic resource actions checked.
30. Route target classification — route path retained; no new defect.
31. Route filters in audit details — only query filters, not response data, are copied; no new finding.
32. Post-response append failure — logged but cannot alter completed response; existing documented best-effort semantics and #728 reviewed.
33. Audit list endpoint — Catalog Admin boundary, no-store header and invalid-filter response checked.
34. Audit export endpoint — bounded paging and response termination checked; backpressure remains #718.
35. Integrity endpoint — Catalog Admin boundary and no-store header checked; #719/#722/#729.
36. Inventory access audit — event is committed before the inventory projection is returned; existing rollback and boundary tests reviewed.
37. Read-token list/create/revoke endpoints — access controls, one-time secret response and event lifecycle reviewed.
38. Catalog defaults/settings endpoints — settings mutation is atomic with its event; #730/#734 remain relevant for bootstrap/context.
39. Administrator create/update/disable routes — mutation events and actor identity reviewed; #731.
40. Password change denial — rollback of denied evidence remains adjacent issue #713; success transaction reviewed.
41. First-run setup — post-commit event remains #730.
42. Session creation/login — success event shares transaction; request metadata gap remains #734.
43. Session lookup/expiry/logout — explicit lifecycle events checked; opportunistic purge remains #732.
44. System registry mutations — archive, restore, environment, tutorial, pipeline and module changes have structured event producers.
45. System create/provision — event is emitted after tenant/module resource creation; multi-resource crash recovery remains documented in ADR-0022.
46. System deletion — Catalog row/event transaction and subsequent filesystem cleanup checked; deletion recovery/audit sequencing remains #655–#657.
47. Tutorial reset — per-system filesystem cleanup, Catalog row deletion and event append are not a single transaction; existing lifecycle/recovery work #655–#657 covers this boundary.
48. Pipeline creation/deletion — Catalog metadata and event append are wrapped atomically.
49. Pipeline provisioning from scratch — constituent system and pipeline events reviewed; no additional isolated audit defect established.
50. Pipeline provisioning from existing systems — clone events and terminal pipeline event reviewed; cross-resource recovery boundary remains ADR-0022.
51. Clone structure-only path — Catalog create and clone events checked; tenant audit data is not the Catalog audit source of truth.
52. Clone full/de-identified path — separate clone event actions checked; token and username clone gaps remain #737–#738.
53. Clone unmasked path — explicit confirmation and distinct audit action checked; no new finding.
54. De-identification audit reset — tenant audit log is replaced with a genesis record; distinct from Catalog audit and documented scope boundary.
55. Change-package create/import — metadata mutation and event are wrapped atomically; no new finding.
56. Change-package export — export is a read-only route with generic route outcome evidence; no specific export event is emitted.
57. Change-package TEST verification — Catalog status update and event are atomic; no new finding.
58. Package promotion — target tenant audit, Catalog promotion event, package status and promotion history span databases/filesystem; ADR-0022 records the cross-resource limitation.
59. Promotion payload minimisation — package diff details and source/target metadata checked; tenant-sensitive promotion diff remains #736.
60. Promotion backup linkage — backup filename is included in promotion event; underlying partial backup evidence gap is recorded as #742.
61. System backup component discovery — Books, ERP and satellite databases are enumerated; optional/unprovisioned components are distinguishable in the manifest only in part.
62. System backup failure handling — ERP and satellite snapshot exceptions are swallowed, with no explicit failed-component list in the audit event; **new finding #742**.
63. Restore overwrite/new-system paths — restore events occur after external file/database writes; documented recovery limitation reviewed, no duplicate issue raised.
64. Legacy Catalog migration and operations guide — migration marker, legacy event conversion, retention, off-host export and integrity guidance checked against ADR-0022 and existing migration issues.

**New finding:** [#742 — Distinguish complete and partial system backups in audit evidence](https://github.com/chrissherlock/entry/issues/742). The backup workflow suppresses ERP/satellite snapshot errors and records only included components, so the audit trail cannot distinguish an absent optional component from an expected component omitted due to a snapshot failure.

**Existing issues referenced:** #713, #715–#724, #725–#738, #740–#741, #655–#657. ADR-0021 and ADR-0022 and the Catalog audit operations guide were cross-checked.

No application source or tests were changed; no tests were run. The Catalog audit remains in progress.

---

### Batch 13 — 64 areas: Catalog audit operator interface, clone evidence and lifecycle failure paths

This batch reviewed the Catalog audit operator interface and its accessible presentation, the audit-related clone and pipeline event paths, package and promotion evidence, backup/restore event sequencing, deletion/reset boundaries, and test/operations documentation.

1. Catalog audit tab structure and panel relationship — checked tab/panel association and heading semantics.
2. Audit table column semantics — reviewed headers and event-field mapping.
3. Actor filter label and input semantics — explicitly labelled; no new finding.
4. Action filter label and input semantics — labelled; wildcard placeholder mismatch remains #740.
5. Outcome filter semantics — labelled select with success/denied/failure values; no new finding.
6. Filter submission model — explicit Apply filters action; no new finding.
7. Audit status announcement — status region uses role=status; no new finding.
8. Loading state — visible table loading message; no new finding.
9. Empty-result state — clear no-matches message; no new finding.
10. Request failure state — error text is escaped before insertion; no new finding.
11. Event actor rendering — actor/auth method escaped; no new finding.
12. Action and target rendering — escaped text/code output; no new finding.
13. Outcome badge rendering — outcome text escaped; no new finding.
14. Request ID rendering — escaped and displayed as code; no new finding.
15. Detail disclosure — native details/summary element used; no new finding.
16. Detail JSON rendering — serialised then escaped; no raw HTML injection found.
17. Source IP/user-agent presentation — restricted to authenticated audit interface; no new finding.
18. Cursor control — disabled when no next cursor; overlapping/stale response remains #741.
19. Search reload behaviour — cursor resets; request-generation race remains #741.
20. Older-page append behaviour — duplicate/overlap risk remains #741.
21. Export filter propagation — actor/action/outcome passed; time filters are not exposed in the current UI; recorded as an operator-interface limitation, not a separate defect in this batch.
22. Export limit handling — UI removes page limit for full export; server streams pages; backpressure remains #718.
23. Integrity action — explicit button calls full-chain verification; verifier memory scaling remains #719.
24. Integrity success presentation — shows count and head hash; no new defect.
25. Integrity failure presentation — shows first event and reason; no new defect.
26. Audit tab entry — loading is triggered when the tab is activated; no new finding.
27. Sensitive content in event details — JSON is escaped and only visible to Catalog Admin; content minimisation remains #736.
28. API no-store behaviour — list/export/integrity routes set no-store; no new finding.
29. Audit access self-recording — route completion event is emitted after response; already reviewed in #728/#734.
30. Audit UI and API filter contract — exact action matching mismatch remains #740; no additional mismatch confirmed.
31. Full-unmasked clone target audit — target tenant event is inserted in the target DB transaction with copied credential revocation; no new finding.
32. Full-unmasked clone source audit — source tenant event append is wrapped in an empty catch; new issue #743.
33. Full-unmasked clone Catalog audit — distinct Catalog event is appended after the source attempt; it does not prove source append success; #743.
34. Full-unmasked clone source/target identifiers — source and target slugs and environment are retained in safe audit metadata; no separate issue.
35. Full-unmasked clone confirmation — backend requires explicit boolean confirmation; no new finding.
36. Full-unmasked clone credential reset — copied sessions and API tokens are deleted in target; no new finding.
37. Full-unmasked clone audit timestamp — source/target events use the same captured UTC timestamp; no new finding.
38. Full-unmasked clone failure cleanup — target clone files are removed on caught clone errors; cross-resource durability remains an architectural boundary.
39. De-identified clone audit event — Catalog event includes clone mode and de-identification summary; username and token issues remain #737–#738.
40. Structure-only clone event — event records source, mode, environment and user-migration summary; no new finding.
41. Clone actor representation — Catalog event records username; stable Catalog actor ID coverage remains #731 where applicable.
42. Clone source audit on de-identified mode — source-side tenant event is not asserted as part of the de-identified clone contract; no separate defect established.
43. Pipeline-from-scratch creation event — records pipeline and created stage slugs; no new finding.
44. Pipeline-from-existing event — records source environment and created target slugs; no new finding.
45. Pipeline failure cleanup — pipeline deletion event may be emitted during cleanup; existing multi-resource recovery boundary reviewed.
46. Pipeline stage-link mutations — environment and pipeline changes each have Catalog events; Catalog-local transaction wrapping confirmed.
47. Package creation event — package ID, source system/environment, status and checksum prefix recorded; no new finding.
48. Package import event — package ID and checksum prefix recorded; no new finding.
49. Package export request evidence — route-level request event records export access; no separate package-specific export event; no concrete gap established.
50. Package diff preview evidence — route-level request event records read; no separate diff event; no concrete gap established.
51. TEST verification event — package state and Catalog event are transactionally coupled; no new finding.
52. Promotion tenant audit — target tenant migration audit entry is written with promotion metadata; no new finding.
53. Promotion Catalog audit — detailed diff data remains a minimisation issue #736.
54. Promotion history linkage — backup filename and transition metadata are retained; no new finding.
55. Promotion auto-backup — partial backup outcome evidence remains #742.
56. Restore-overwrite event — event follows file replacement and metadata update; cross-resource failure semantics reviewed against existing lifecycle design.
57. Restore-as-new event — Catalog event follows database/attachment/module file writes and registration; failure recovery boundary reviewed, no duplicate finding established.
58. Restore preflight validation — archive database and attachment/module destinations checked before replacement; existing path-preflight tests reviewed.
59. Restore manifest handling — optional malformed manifest is ignored while primary DB validation remains mandatory; no audit-specific defect established.
60. Restore component event details — event records attachments, ERP and app DBs restored; no new finding beyond backup completeness #742.
61. System deletion event — Catalog row removal and audit append are coupled; post-commit cleanup durability remains #655–#657.
62. Tutorial reset event — operation-specific audit action exists; non-atomic lifecycle remains #655–#657 and authorization scoping #658.
63. Catalog shutdown and audit-store close — Catalog DB close and trace-store cleanup paths checked; no new audit persistence defect confirmed.
64. Test and operator-contract cross-check — HTTP audit tests cover access, filters, export and integrity; clone, lifecycle and restore tests do not inject source-audit failure, which supports #743.

**New finding:** [#743 — Surface failed source audit writes for full unmasked clones](https://github.com/chrissherlock/entry/issues/743). The source tenant audit insert is suppressed by an empty catch block. The operation can return success and append a Catalog event while the source tenant's required audit record is absent.

**Existing issues referenced:** #713, #715–#724, #725–#743, #655–#658. The Catalog operations guide, ADR-0022 and Catalog administration manual were cross-checked.

No application source or tests were changed; no tests were run. The Catalog audit remains in progress.

---

## 4. Detailed issue register

All issues below were open when this report was prepared. The issue tracker remains the source of truth for current state and acceptance criteria. The descriptions here summarise why each item was logged and the main remediation expected; follow the linked issue for the complete reproduction, source references and acceptance criteria.

**Fix PR/commit tracking rule:** no fixing PR or implementation commit is currently linked for these findings. The audited branch and [PR #675](https://github.com/chrissherlock/entry/pull/675) are review provenance only, not evidence that these audit findings have been fixed. The PR/commit column is intentionally marked pending and should be updated only when a real remediation exists.

| Issue | Finding and required remediation | Status at report date | Fix PR / commit |
|---|---|---|---|
| [#715](https://github.com/chrissherlock/entry/issues/715) | **API-key redaction hardening.** Key-name matching misses common variants such as `apiKey`, `api_key` and `api-key`, including free-form string labels. Harden recursive key/value redaction and add variants/sentinel tests. This was logged as hardening; no current caller passing a raw API key was established in the inspected call sites. | Open | Pending — not yet fixed |
| [#716](https://github.com/chrissherlock/entry/issues/716) | **HTTP failure reason classification.** Non-authentication HTTP failures at 400+ are assigned a server-error reason, misclassifying client errors such as 400/404/409. Map status classes and specific outcomes accurately; test representative response codes. | Open | Pending — not yet fixed |
| [#717](https://github.com/chrissherlock/entry/issues/717) | **Invalid audit outcomes fail open.** Unsupported outcome values are silently coerced to `success`. Reject invalid values rather than recording false success; add writer-level tests. Existing call sites inspected used valid values, so no current misclassified caller was demonstrated. | Open | Pending — not yet fixed |
| [#718](https://github.com/chrissherlock/entry/issues/718) | **NDJSON export ignores response backpressure.** Export pages are bounded, but `res.write()` return values are ignored and the stream never waits for `drain`. Make streaming backpressure-aware and test a slow client/large export. | Open | Pending — not yet fixed |
| [#719](https://github.com/chrissherlock/entry/issues/719) | **Integrity verification loads the full history into memory.** `verify()` uses an all-rows query, retaining the entire event history/details. Verify incrementally with coherent snapshot semantics and bounded memory; test append concurrency during verification. | Open | Pending — not yet fixed |
| [#720](https://github.com/chrissherlock/entry/issues/720) | **Timestamp and time-range validation.** Writer accepts arbitrary truthy `occurredAt`; list filters compare `from`/`to` lexically without validating timestamps or reversed ranges. Validate canonical timestamps and ranges; add boundary tests. | Open | Pending — not yet fixed |
| [#721](https://github.com/chrissherlock/entry/issues/721) | **Malformed details JSON is hidden.** List handling catches parse errors and substitutes `{}`, while integrity verification reports invalid JSON. Surface corruption explicitly in list/export rather than making a damaged record look empty. | Open | Pending — not yet fixed |
| [#722](https://github.com/chrissherlock/entry/issues/722) | **Unknown event versions are not rejected.** Writer emits v1, but verifier includes arbitrary stored versions in v1 canonical reconstruction without version dispatch/rejection. Reject unsupported versions or implement version-specific verification; test unknown versions. | Open | Pending — not yet fixed |
| [#723](https://github.com/chrissherlock/entry/issues/723) | **Legacy audit migration is unbounded.** Migration reads all legacy rows/details into memory before conversion. Convert incrementally while preserving atomic migration semantics and add large-table coverage. | Open | Pending — not yet fixed |
| [#724](https://github.com/chrissherlock/entry/issues/724) | **Audit time-range query scalability.** The occurred-at index does not generally satisfy ordering by ID for variable timestamps; actor substring search is not accelerated by an ordinary B-tree. Measure query plans and add appropriate indexing/query strategy where justified. | Open | Pending — not yet fixed |
| [#725](https://github.com/chrissherlock/entry/issues/725) | **Non-object legacy details are not preserved.** Migration spreads parsed arrays/strings into an object, changing their original JSON shape/content. Preserve original payload and represent migration metadata without silently coercing the legacy value. | Open | Pending — not yet fixed |
| [#726](https://github.com/chrissherlock/entry/issues/726) | **Sparse arrays hash inconsistently.** Sanitisation preserves sparse-array holes; persistence via JSON turns holes into null, while canonical `stableJson()` emits empty slots. Normalise sparse arrays before hashing and test immediate verification. | Open | Pending — not yet fixed |
| [#727](https://github.com/chrissherlock/entry/issues/727) | **Malformed legacy payload bytes are discarded.** Migration replaces invalid JSON with a marker object and then drops the legacy table, losing original bytes useful for forensics. Preserve malformed raw payload in a safe recoverable form while flagging corruption. | Open | Pending — not yet fixed |
| [#728](https://github.com/chrissherlock/entry/issues/728) | **Premature response termination is not audited.** Middleware listens only for response `finish`; client disconnect/response `close` before finish can leave no outcome event, even after a mutation committed. Record premature termination accurately and test disconnect after commit. | Open | Pending — not yet fixed |
| [#729](https://github.com/chrissherlock/entry/issues/729) | **Event IDs are outside the hash-chain payload.** IDs drive ordering/pagination but are omitted from the canonical payload and verifier. Include identity in a versioned integrity design; handle compatibility and test ID tampering/reordering. | Open | Pending — not yet fixed |
| [#730](https://github.com/chrissherlock/entry/issues/730) | **Catalog Admin bootstrap/migration lacks complete audit and atomicity.** Default/bootstrap seeding and legacy admin import do not consistently append detailed bootstrap events. First-run setup commits account/token state before appending its event. Define bootstrap event semantics and make relevant state/event changes atomic; add failure/restart tests. | Open | Pending — not yet fixed |
| [#731](https://github.com/chrissherlock/entry/issues/731) | **Mutation events omit stable administrator IDs.** Most `recordCatalogEvent(actorUsername, ...)` paths preserve only a username and leave `actor_id` empty. Record stable principal ID separately from the username snapshot; test rename/identity continuity. | Open | Pending — not yet fixed |
| [#732](https://github.com/chrissherlock/entry/issues/732) | **Expired sessions are silently purged.** `createCatalogSession()` deletes expired sessions before they are necessarily looked up, so the expiry event is lost depending on request order. Record expiry/aggregate cleanup evidence transactionally and test cleanup-before-lookup. | Open | Pending — not yet fixed |
| [#733](https://github.com/chrissherlock/entry/issues/733) | **Rejected tenant service-token authentication is not always recorded.** A valid-format token identifying an existing tenant but rejected by tenant auth can return 401 before normal Catalog route instrumentation. Record a safe authentication-denial event for the rejected path, including inventory boundary behaviour. | Open | Pending — not yet fixed |
| [#734](https://github.com/chrissherlock/entry/issues/734) | **Authentication/setup events lack request metadata.** Catalog login/logout/first-run setup events are emitted outside middleware that establishes request ID, source IP and user-agent context. Propagate safe request metadata into these events without recording credentials. | Open | Pending — not yet fixed |
| [#735](https://github.com/chrissherlock/entry/issues/735) | **Security requests rejected before Catalog router instrumentation are not audited.** Global CSRF rejection and inventory bearer rate-limit rejection can terminate before Catalog request middleware. Add appropriately bounded pre-router security events; avoid rate-limit-triggered audit amplification and preserve trusted proxy/IP semantics. | Open | Pending — not yet fixed |
| [#736](https://github.com/chrissherlock/entry/issues/736) | **Package promotion copies tenant configuration values into Catalog-wide audit.** Event includes raw `diff.sections`, including arbitrary descriptions, recurring-template line data and memo text. Keep Catalog-wide event metadata-only; retain detailed change evidence in tenant-local audit; add sentinel-string tests for JSON and NDJSON. | Open | Pending — not yet fixed |
| [#737](https://github.com/chrissherlock/entry/issues/737) | **De-identified clones retain tenant API tokens.** The clone copies the source DB and de-identification removes sessions but does not delete `api_tokens`. A source bearer credential may therefore authenticate against the clone. Revoke/delete copied tokens in the de-identification transaction and test source token valid on source but rejected on clone. | Open | Pending — not yet fixed |
| [#738](https://github.com/chrissherlock/entry/issues/738) | **De-identified clones retain identifying usernames.** User names are pseudonymised, but `users.username` remains unchanged; email/name-based identifiers can survive. Pseudonymise usernames while preserving uniqueness/FKs and usable clone administration; test usernames and related creator/actor metadata. | Open | Pending — not yet fixed |
| [#740](https://github.com/chrissherlock/entry/issues/740) | **Action filter guidance does not match matching semantics.** The UI placeholder says `catalog.*`, but the API/model performs exact equality. Support safe namespace/prefix matching or correct the UI guidance, and test UI/API/export consistency. | Open | Pending — not yet fixed |
| [#741](https://github.com/chrissherlock/entry/issues/741) | **Audit UI pagination accepts overlapping/stale responses.** Rapid clicks can append the same cursor page twice; a pending older-page response can contaminate a new filter result and overwrite its cursor. Add in-flight and query-generation guards with deterministic UI tests. | Open | Pending — not yet fixed |
| [#742](https://github.com/chrissherlock/entry/issues/742) | **Partial backup outcomes are not explicit in audit evidence.** ERP and satellite snapshot failures are swallowed; the event lists included components but not components that failed, so operators cannot distinguish unprovisioned components from incomplete backup attempts. Record structured completeness and safe failure classifications, and expose partial completion or fail when required components cannot be included. | Open | Pending — not yet fixed |
| [#743](https://github.com/chrissherlock/entry/issues/743) | **Source audit failure is hidden during full unmasked cloning.** The source tenant audit insert is inside an empty catch, so the clone can succeed and the Catalog event can be written even when the source audit record is missing. Define durable multi-resource outcome/reconciliation semantics, expose source-write success in Catalog evidence, and test injected source-audit failure. | Open | Pending — not yet fixed |

### 4.1 Adjacent Catalog audit records

These are relevant to the overall audit work but are not part of the #715–#738 issue sequence:

- [#713 — Persist denied Catalog password-change audit events after transaction rollback](https://github.com/chrissherlock/entry/issues/713). The denied event is appended inside a mutation transaction that then rolls back when the method throws, so the denial evidence is rolled back too. It was referenced during the administrator password-change review. **Open; no fix PR/commit linked.**
- [#714 — Optional enhancement: automatically archive Catalog audit events to immutable off-host storage](https://github.com/chrissherlock/entry/issues/714). The current documented contract makes immutable off-host archival an operator responsibility. A local hash chain cannot protect against an operator with sufficient DB access who can rewrite the database and recompute the chain. This issue proposes optional automated provider-neutral archival with durable checkpoints/retries and verifiable manifests. It is an enhancement, not a defect against the current documented contract. **Open; no fix PR/commit linked.**

---

## 5. Issue-to-remediation tracking

The issue register above is the discovery record. This section is the implementation record and should be updated as remediation proceeds.

| Issue(s) | Remediation PR | Fix commit(s) | Validation evidence | State |
|---|---|---|---|---|
| #715–#738, #740–#743 | Not yet created | Not yet created | Not yet run for remediation | Open |
| #713 (adjacent) | Not yet created | Not yet created | Not yet run for remediation | Open |
| #714 (optional enhancement) | Not yet created | Not yet created | Not yet run for remediation | Open |

When a fix is undertaken:

1. Link the issue to the actual fixing PR.
2. Record the relevant commit SHA(s), especially where a PR has multiple corrective commits.
3. Record tests and CI runs against the exact fixing commit; link workflow runs.
4. Record review outcomes, follow-up issues and any accepted limitations.
5. Update the issue's state only when its acceptance criteria are actually satisfied.
6. Do not use [PR #675](https://github.com/chrissherlock/entry/pull/675) as a fix reference for these findings unless a specific audit issue is demonstrably implemented in that PR and the corresponding change is verified. At the time of this report, #675 is only the audited draft PR/branch provenance.

---

## 6. Current conclusions and next checkpoint

- The eleven completed batches cover 240 review areas.
- Issues #715–#738 and #740–#741 are open and have detailed issue records in GitHub.
- #713 is an adjacent administrator password-change audit finding; #714 is an optional archival enhancement.
- No audit finding is marked fixed in this report.
- No application source or tests were modified during the audit batches, and no tests were run.
- The Catalog audit is still in progress and is not yet declared exhausted. The next review batch should continue into remaining Catalog audit consumers, less-covered event producers and operational recovery paths, preserving earlier entries and extending the issue-to-remediation table where necessary.

**Next update:** append the next batch of reviewed areas and any new findings when the user requests continuation. Do not replace or rewrite the earlier batch history.
