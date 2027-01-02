# Entry application-wide security hardening programme

**Status:** Programme established; application-wide audit not yet complete  
**Umbrella issue:** [#796 — Establish application-wide security hardening and assurance](https://github.com/chrissherlock/entry/issues/796)  
**Last reviewed:** 2026-12-29

> This is the authoritative, living security programme document for Entry. It records the security model, audit coverage, evidence, decisions, risks and remediation roadmap across the application. A listed control or subsystem is not considered secure merely because it appears here. Status must be supported by current source and verification evidence.

## Issue metadata and dependency presentation

Every maintained GitHub issue in this security programme must begin with a compact Markdown metadata table immediately after any title/introductory sentence. Do not compress scope, priority, wave, dependencies and related work into a single bold inline paragraph.

Use this consistent shape (omit rows that genuinely do not apply): The column headings are **Issue attribute** and **Details**; do not use generic headings such as “Field” and “Value”.

| **Issue attribute** | **Details** |
|---|---|
| **Scope** | `scope:module:catalog` |
| **Parent** | #NNN — parent/umbrella issue (mandatory for child issues; omit only for top-level issues) |
| **Priority** | P0 |
| **Wave** | 1 |
| **Depends on** | #NNN — active blocking prerequisite description |
| **Resolved prerequisites** | #NNN, #NNN — completed implementation/security prerequisites |
| **Related work** | #NNN — separately owned work that is not a blocking dependency |

Rules:
- Include **Parent** whenever an issue belongs to a parent/umbrella issue. Parent expresses hierarchy and ownership; it is not a blocking dependency.
- Omit **Parent** only for a genuinely top-level issue.
- Distinguish active blocking dependencies from completed/resolved prerequisites.
- Put separately owned adjacent work under **Related work**, not under **Depends on**.
- Link issue numbers and add a short ownership/context phrase where it helps.
- Keep labels and metadata consistent, but do not invent repository labels or imply that a prose scope value is an applied GitHub label.
- Keep the table concise; detailed dependency rationale belongs in the body.
- When cleaning an existing issue, replace the old inline metadata rather than leaving both representations.
- Apply the same convention to parent and child issues so dependency graphs are quickly scannable.

## 1. Purpose and programme rules

Entry is an API-first accounting application intended to grow into a broad ERP. Security therefore has to be treated as a system property spanning shared platform services, modules, integrations, deployment and operations—not as a collection of isolated input-validation fixes.

### Current Catalog filesystem disposition — 24 December 2026

The Catalog storage work now has distinct, completed containment/trust and provisioning-reservation layers. Cross-UID path trust and destructive-operation preflight (#780) are complete and merged through PRs #675, #800 and #801. The path-containment parent #672 is closed completed; its shared resolver, call-site coverage, legacy migration containment and cross-UID boundary are delivered. Generation-bound provisioning (#782) is complete and merged through PR #792 at `0d9e5699c507e111265fcf21e5a59e0ec4cac73a`; create, clone and restore-as-new reserve the complete namespace before mutation and bind Catalog identities to immutable generations. Cleanup and restore-overwrite fencing remains open in #783, while exhaustive per-mutation/process-kill provisioning fault injection is separately tracked in #805. [#673](https://github.com/chrissherlock/entry/issues/673) is closed as **not planned**: a native directory-handle adapter was not justified for the supported deployment threat model. None of these controls claims atomic filesystem-object identity or general TOCTOU elimination; the trusted Entry process UID, root and privileged administrators remain outside the protection boundary.

This programme coordinates focused security work without replacing it. Existing subsystem issues and design documents remain the source of detailed implementation requirements. The global document links and tracks them, prevents duplicated work, and makes unaudited areas visible.

Programme rules:

1. **Evidence before conclusions.** Every finding and completion claim must cite current source paths/symbols, relevant tests, and observed verification results.
2. **Unknown is not safe.** Uninspected or insufficiently verified areas are marked *Not yet audited* or *Evidence incomplete*.
3. **Separate implementation from assurance.** A control may exist without being tested; a test may exist without running in CI; a CI pass may not establish platform-specific operational behaviour.
4. **Audit callers and data flows.** Reviewing a helper alone does not establish that every caller uses it correctly.
5. **Check for existing work.** Search issues, PRs and subsystem documents before creating new findings. Link and update existing work where it already covers the problem.
6. **Make fixes adversarially testable.** Acceptance criteria should describe attacker-controlled inputs, trust assumptions, expected denial/containment and regression evidence.
7. **Record limits.** Document residual risks, unsupported platforms, privileged-actor assumptions and any accepted exceptions.
8. **Revisit after change.** Security-relevant changes trigger review of the affected inventory, threat assumptions, tests and this document.

## 2. Security objectives

Entry's security objectives are to:

- prevent unauthorised access to systems, books, legal entities, records and operations;
- preserve confidentiality of employee, payroll, banking, customer, supplier and other sensitive information;
- preserve integrity of accounting records, approvals, payments, tax data, inventory and configuration;
- prevent cross-tenant and cross-entity data access or mutation;
- ensure privileged and sensitive actions are authorised, attributable and auditable;
- protect credentials, cryptographic material, backups and integration identities;
- constrain untrusted input at API, browser, file, database, message and operating-system boundaries;
- fail safely when security-critical inspection or authorisation cannot be completed;
- support secure installation, upgrade, operation, recovery and incident investigation;
- maintain security controls consistently across supported operating systems and deployment profiles.

## 3. Initial threat model

### 3.1 Assets

The initial asset inventory includes, at minimum:

| Asset class | Examples | Security properties |
|---|---|---|
| Identity material | Password hashes, sessions, tokens, API keys, service credentials | Confidentiality, integrity, revocation |
| Tenant and accounting data | Systems, books, entities, journals, ledgers, balances, invoices | Tenant isolation, integrity, confidentiality |
| High-sensitivity business data | Payroll, employee records, bank details, payment instructions, tax records | Strong confidentiality and integrity |
| Authorisation state | Roles, grants, capabilities, SoD rules, approval state | Integrity, least privilege, traceability |
| Files and exports | Attachments, imports, reports, backups, restore archives | Confidentiality, integrity, path containment |
| Integration state | Webhook secrets, OAuth credentials, outbox events, inbound payloads | Authentication, integrity, replay resistance |
| Security evidence | Audit events, logs, alerts, verification results | Integrity, confidentiality, availability |
| Runtime and deployment | Configuration, database, filesystem, service processes, CI/release artifacts | Integrity, least privilege, availability |
| Cryptographic material | Signing/encryption keys, certificates, random secrets | Confidentiality, lifecycle integrity |

This is an initial taxonomy, not a completed data inventory. Exact storage locations, flows, retention and access paths must be established during subsystem audits.

### 3.2 Principals and adversaries

The audit must distinguish:

- unauthenticated remote users;
- authenticated users with ordinary, restricted or elevated roles;
- malicious or compromised tenant users;
- users attempting cross-system, cross-book or cross-entity access;
- compromised integration identities and malicious webhook/API senders;
- attackers controlling uploaded files, archive entries, filenames, payloads or other request data;
- local users/processes with different operating-system identities;
- compromised dependencies, build tooling or CI credentials;
- operators and administrators, including accidental misuse;
- same-UID, root or otherwise privileged local actors, where a subsystem explicitly excludes them.

The threat model must not silently treat an authenticated user, tenant administrator, integration or local process as trustworthy for every operation. Each boundary needs an explicit authority and data-scope check.

### 3.3 Trust boundaries

The following boundaries are in scope and require source-level mapping:

1. Browser/client to HTTP/API server.
2. Authentication middleware to route/controller and service layers.
3. User/service identity to system, book, entity and record scope.
4. Module boundary to shared platform packages and shared persistence.
5. Entry to databases, filesystem paths, temporary storage and backups.
6. Entry to external services, payment/banking providers, tax services and other integrations.
7. Webhook/event producers to consumers, queues and outbox dispatch.
8. Application process to operating system, service manager and deployment environment.
9. Developer workstation/CI to dependency, build, release and artifact pipelines.
10. Operator/administrator to configuration, recovery and maintenance interfaces.

Trust-boundary diagrams and concrete data flows are to be added as audits establish the actual implementation.

### 3.4 Threat scenarios to test

The audit should actively consider:

- privilege escalation through missing, inconsistent or fail-open permission checks;
- cross-tenant or cross-book object-reference substitution;
- mass assignment or mutation of protected accounting/security fields;
- replay, forged identity metadata, confused-deputy and webhook-authentication failures;
- stored/reflected/DOM XSS and unsafe HTML/URL interpretation;
- path traversal, symlink substitution, unsafe archive extraction and filesystem permission/ACL weaknesses;
- SQL, command, template, parser and deserialisation injection;
- secret disclosure through logs, errors, exports, backups or frontend state;
- race conditions and partial failure in financial, approval, outbox and destructive workflows;
- denial of service through uploads, expensive queries, retries, queues, locks or unbounded processing;
- supply-chain compromise through dependencies, install scripts, CI permissions or release artifacts;
- unsafe defaults or platform differences in installation, upgrade and runtime configuration.

## 4. Security architecture and invariants

This section is an architecture baseline to validate against source, not a claim that every invariant is currently implemented.

### 4.1 Identity and authority

- Authentication establishes a principal; it does not by itself authorise an operation.
- Authorisation must be checked server-side at the operation and object/data-scope boundary.
- Tenant/system/book/entity scope must be derived from trusted server-side context and validated against the target object.
- Privileged actions should use explicit, narrowly scoped grants and enforce separation-of-duties requirements where applicable.
- Missing, malformed, unknown or unresolvable security context must not silently grant access.
- Capability information exposed to clients is advisory UI information; the server remains authoritative.

#### Catalog-mode tenant identity binding — #643 AC-02.1

In Catalog multi-database mode, `systems.erp_guid` is the sole canonical tenant identity. The per-tenant `erp_metadata.erp_guid` value is a mirror that must be verified against the Catalog value; it is not an alternate authority. The Catalog system lookup resolves the tenant, and `catalog.getSystemContext()` opens the registered tenant context with the Catalog GUID as the expected ERP identity. The ERP opener rejects missing, malformed, ambiguous or mismatched metadata before the authenticated request is accepted.

Both human-session and managed-integration bearer authentication bind a frozen request identity context only after Catalog system resolution, tenant authentication and ERP metadata verification. The binding is `req.identityContext.tenantErpGuid`, sourced from the resolved Catalog system. The request binder independently checks the attached ERP metadata mirror against that value. Caller-supplied identity headers are not used. A mismatch fails closed with `ERP_IDENTITY_MISMATCH`; the GUID itself is not included in the safe error response or operator trace.

Shared identity context-token cutover was owned by [#939](https://github.com/chrissherlock/entry/issues/939), a P0 child of [#643](https://github.com/chrissherlock/entry/issues/643), and is complete in [PR #940](https://github.com/chrissherlock/entry/pull/940). The sole supported format is the HMAC-SHA256 signed `erp2` token carrying `tokenVersion: 2` and the canonical `{ tenantErpGuid, principalType, principalId }` envelope. The issuer requires the trusted server-resolved envelope; the verifier rejects every other token version and validates signature, canonical encoding, expiry and typed claims. Both Books identity-context issuance routes pass `req.identityContext`. The Leasing bearer/header receiver no longer dispatches by the retired prefix and constructs its actor from typed principal claims. Correctly signed legacy-token rejection is covered over both Bearer and `X-Entry-Identity` transports. Exact-head CI [#51933414352](https://github.com/chrissherlock/entry/actions/runs/51933414352) passed. Single-database identity and Catalog Admin remain distinct authority cases.

#### Catalog-mode typed principals — #643 AC-02.2 and AC-02.3

Human-session requests bind `principalType: human` and the canonical decimal-string `principalId` from the authenticated tenant-local `users.id` reached through the session lookup. The request guard independently compares the envelope ID with the authenticated user row; disabled, expired, missing-user and orphaned sessions fail closed.

Integration bearer requests bind `principalType: integration` and `principalId` from the tenant-local `integrations.id` reached through the authenticated `api_tokens.integration_id` relationship. The credential `api_tokens.id` is not the principal ID. A token explicitly linked to an integration is rejected if the linked row is malformed, missing or disabled; it cannot degrade to a generic service-token identity. Credential rotation preserves the integration record and therefore preserves the principal ID. Tenant database isolation prevents a credential from resolving against another tenant's integration table. Generic service-token Core denial remains AC-02.4, and durable service-account identity remains #639.

#### Generic service-token Core eligibility — #643 AC-02.4

Generic service-token authentication does not create a durable principal: its `principalType` is `service_token`, its token ID/name/owner metadata remain credential or attribution fields, and the request identity context has no `principalId`. The Entry.Core router rejects this credential class after authentication and before actor resolution or membership evaluation with HTTP 403 `CORE_PRINCIPAL_REQUIRED`. The denial does not depend on token ID, name, owner metadata or caller-supplied actor fields. Typed integration bearers remain a distinct authenticated principal class.

Durable service-account identity and any future Core eligibility for it remain assigned to [#639](https://github.com/chrissherlock/entry/issues/639). Do not fabricate a service-account principal from generic token metadata; extend the Core guard only when #639 supplies a durable record-backed identity contract.

#### Caller-controlled identity and Catalog Admin separation — #643 AC-02.5

The tenant identity binder accepts only server-resolved Catalog and authenticated tenant-local user/integration records. Its frozen, non-writable request envelope cannot be replaced by header, query or body values. Usernames, email addresses, display names, slugs, token names, credential IDs and actor fields remain descriptive or request data, not principal authority. `X-External-Actor` is retained separately as attribution metadata and never enters `req.identityContext`.

Catalog Admin sessions populate `req.catalogUser`, not tenant `req.user`, and cannot enter the ERP/Core trust boundary. Tenant `requireAuth` rejects this authority plane with `CATALOG_ADMIN_NOT_TENANT_PRINCIPAL`; Catalog Admin continues to use its dedicated authorization path.

AC-02.1–AC-02.8 are verified and merged in PRs #909–#916 and [#938](https://github.com/chrissherlock/entry/pull/938). The single-database identity/bootstrap work in #938 merged as `ac27e4bbc10f2a16e21ae5d5c5fe3bf7645fae4a`; exact-head CI [#51930944839](https://github.com/chrissherlock/entry/actions/runs/51930944839) and profiling [#51930944835](https://github.com/chrissherlock/entry/actions/runs/51930944835) passed. AC-03.1–AC-03.3 and legacy-token retirement are verified in [PR #940](https://github.com/chrissherlock/entry/pull/940), CI [#51933414352](https://github.com/chrissherlock/entry/actions/runs/51933414352); AC-03.4 is verified in [PR #942](https://github.com/chrissherlock/entry/pull/942), CI [#51936559279](https://github.com/chrissherlock/entry/actions/runs/51936559279) and profiling [#51936559311](https://github.com/chrissherlock/entry/actions/runs/51936559311). AC-04.1–AC-04.4 are verified in PRs [#943](https://github.com/chrissherlock/entry/pull/943), [#941](https://github.com/chrissherlock/entry/pull/941), [#944](https://github.com/chrissherlock/entry/pull/944) and [#945](https://github.com/chrissherlock/entry/pull/945), with exact-head CI/profiling recorded in #643. AC-05.1–AC-05.3 are verified in [#946](https://github.com/chrissherlock/entry/pull/946), [#949](https://github.com/chrissherlock/entry/pull/949) and [#950](https://github.com/chrissherlock/entry/pull/950). AC-05.4 is reconciling the five canonical documents; AC-05.5 remains the final exact-head evidence handoff to [#638](https://github.com/chrissherlock/entry/issues/638). See [#643](https://github.com/chrissherlock/entry/issues/643), the [subsystem contract](tenant-bound-principal-context.md) and the [operator runbook](../../docs/operations/tenant-bound-principal-context-runbook.md).

### 4.2 Data and transaction integrity

- Financial and security-sensitive mutations must preserve domain invariants inside the transaction boundary.
- Approval, posting, payment and other consequential workflows must not rely solely on client-side state.
- Retryable asynchronous work must define idempotency, replay handling and event identity semantics.
- Audit records should capture who/what acted, scope, action, outcome and correlation context without leaking secrets.

### 4.3 Input and output boundaries

- Validate types, shape, size, encoding and semantic constraints at every untrusted boundary.
- Use parameterised database operations and safe APIs for command, template and HTML contexts.
- Encode output for its destination context; do not treat sanitisation as a substitute for contextual encoding.
- Treat uploaded files, archive metadata, filenames, webhook payloads and integration responses as untrusted.
- Fail closed when a security-critical validation or trust inspection cannot complete.

### 4.4 Filesystem and deployment

- Resolve and validate paths against an explicit trusted root; reject unexpected symlinks and special objects.
- Define ownership, mode and ACL policy for directories and regular files separately.
- Ensure destructive operations preflight all relevant targets before the first mutation.
- Verify runtime-created paths as well as pre-existing paths.
- Document platform-specific assumptions and test them on the supported deployment profiles.

### 4.5 Secrets and cryptography

- Secrets must not be committed, logged or exposed to clients.
- Key generation, storage, access, rotation, revocation and backup must be documented.
- Cryptographic choices must be reviewed for purpose and lifecycle, not merely algorithm presence.
- Password storage, token signing, encryption and transport security require separate control and test evidence.

## 5. Audit method and evidence standard

Each audit batch should follow this sequence:

1. Define the component, entry points, assets, principals and trust boundaries.
2. Identify routes, middleware, models, services, jobs, scripts, configuration, tests and documentation involved.
3. Trace data and authority from ingress through validation, authorisation, mutation and output.
4. Inspect all relevant callers, error paths, fallback paths, retries and platform branches.
5. Search existing issues and PRs for overlapping findings.
6. Record each finding with source evidence and a concrete attack scenario.
7. Define remediation and regression acceptance criteria before marking the finding resolved.
8. Run focused tests, broader relevant tests and platform checks where required.
9. Re-review adjacent paths and update this programme and subsystem documents.

### 5.1 Required finding record

Every material finding should include:

- stable identifier and concise title;
- affected subsystem, files and symbols (line numbers are useful but must be refreshed as source changes);
- security property and trust boundary affected;
- attacker principal, prerequisites and attacker-controlled input;
- exploit path/reproduction or reason a proof of concept is inappropriate;
- confidentiality, integrity and availability impact, including tenant/module reach;
- severity and rationale;
- existing mitigations and their limitations;
- proposed change and dependencies;
- regression tests and exact verification commands/results;
- linked issue/PR and implementation status;
- residual risk and review requirement.

### 5.2 Evidence states

Use these states consistently:

| State | Meaning |
|---|---|
| Not yet audited | No adequate source-grounded review has been completed |
| In audit | A bounded review is underway; findings may be incomplete |
| Finding open | A concrete weakness is recorded and remediation is outstanding |
| Design proposed | A mitigation/design exists but is not implemented |
| Implemented, unverified | Source change exists; adequate verification evidence is absent |
| Tested locally | Relevant tests passed in a stated environment |
| CI verified | Relevant CI jobs passed; name the workflow/run and platform |
| Platform verified | Required native/platform-specific evidence exists |
| Residual risk | Mitigation is in place but a documented threat or limitation remains |
| Re-audit required | A relevant change or new evidence invalidated prior assurance |

Issue closure, a green unrelated CI run, or documentation alone does not establish a control as verified.

## 6. Application security-surface inventory

This inventory is deliberately conservative. Initial coverage reflects the existence of workstreams, not completion of their audits.

| Area | Key surfaces to inventory | Initial status | Existing work / next action |
|---|---|---|---|
| Authentication and sessions | Login, password lifecycle, tokens, sessions, recovery, service identities | Not yet audited globally | Map auth routes, models, middleware and tests |
| Authorisation and tenant isolation | Permission evaluation, role mapping, capabilities, system/book/entity scoping, SoD | Partial prior review; global audit incomplete | Check current RBAC/SoD issues; trace every sensitive route and object lookup |
| API/request boundary | Router, middleware order, schemas, validation, CORS/CSRF, limits, error handling | Not yet audited | Build route-to-middleware inventory |
| Database and accounting integrity | Models, repositories, transactions, migrations, posting and approval commands | Not yet audited globally | Map transaction and invariant boundaries |
| Browser/frontend | Rendering, DOM sinks, navigation, CSP, storage, client permissions | Not yet audited globally | Map all rendering and unsafe sink patterns; link existing UX/security work |
| Filesystem and Catalog | Path containment, symlinks, ownership, modes, ACLs, attachments, restore and cleanup | Focused containment/trust and generation-bound provisioning controls implemented; cleanup/overwrite fencing remains open; broader filesystem audit remains incomplete | #672 and #780 completed; #673 closed as not planned; #782 completed; #783 open; #805 tracks additional fault-injection assurance; #744 and devdocs/security/catalog-storage-hardening.md |
| ERP tenant identity and exceptional repair | Catalog canonical tenant GUID, verified ERP metadata mirror, typed human/integration principal binding, signed `erp2` context, receiver tenant comparison, clone/backup/restore provenance and credential isolation, privileged identity repair | Ordinary tenant-bound identity controls are implemented and verified across Catalog and single-database modes; generic service tokens remain ineligible for Core membership pending #639; Catalog Admin remains a separate authority plane. Clone/restore-as-new and same-tenant recovery identity/credential boundaries are covered by disposable integration fixtures. Exceptional same-tenant repair remains governed separately by the tiered evidence policy; no qualifying Level A/B source or production repair implementation is established. | #642 / #643 / #639 / #645 / #646; `devdocs/security/tenant-bound-principal-context.md`; `docs/operations/tenant-bound-principal-context-runbook.md`; `devdocs/security/erp-tenant-identity-repair-evidence.md`; no production bootstrap, repair or tenant mutation authorised |
| Other file/import/export paths | Uploads, archives, reports, generated files, temporary files | Not yet audited | Inventory all filesystem call sites outside Catalog |
| Secrets and cryptography | Secret storage, hashing, signing, encryption, TLS, rotation | Not yet audited | Inventory crypto APIs, config and secret flows |
| Integrations and webhooks | Credentials, signature verification, inbound/outbound payloads, replay, external egress and destination validation | Resolved (#1122) | Webhook destinations enforce HTTPS, public IPv4/IPv6 ranges, DNS revalidation and address pinning, redirect refusal, strict TLS and optional host allowlists. Tests cover rebinding, redirects, reserved ranges and safe failure state. #1103 retains subscription lifecycle audit attribution. |
| Outbox and async processing | Producers, dispatcher, workers, retries, idempotency, event trust | Partial / finding open | Shared outbox and module consumers mapped under #1109; webhook outbound destination/egress policy remains open in #1122; automatic scheduler/worker invocation and deployment configuration still require audit. |
| Audit and privacy | Event coverage, logs, exports, retention, redaction, access to audit records | Not yet audited | Trace sensitive fields into logs/events/exports |
| Deployment and OS | Installers, launchers, service accounts, environment, permissions, upgrades | Partial focused work; global audit incomplete | Relate #130 and Catalog platform trust work; inventory all deployment profiles |
| Dependencies and supply chain | Package manifests, lockfiles, scripts, CI, release and artifact provenance | Not yet audited | Review dependency and workflow attack surface |
| Abuse resistance and availability | Request/upload limits, query cost, queues, retries, locks, resource bounds | Not yet audited | Establish resource-control inventory and adversarial tests |
| ERP modules | Payroll, banking, tax, FX, inventory, procurement, sales, reporting and all registered modules | Not yet audited module-by-module | Create module-to-control/route/data inventory; prioritise sensitive modules |
| Operations and incident response | Monitoring, alerts, response, recovery, restore, vulnerability handling | Not yet audited | Define operational security review and runbooks |

The table must be expanded with concrete source paths, responsible issues and evidence as each audit batch completes. “Partial” means only the explicitly linked area has received focused work; it must not be generalised to the whole row.

## 7. Initial risk and workstream register

This is a coordination index, not a replacement for detailed findings in the linked issues.

| Workstream | Tracking | Current programme interpretation |
|---|---|---|
| Catalog subsystem audit | [#744](https://github.com/chrissherlock/entry/issues/744) | Existing Catalog audit/finding work; map each finding into this programme |
| Catalog path containment | [#672](https://github.com/chrissherlock/entry/issues/672) | Completed and closed; shared resolver, Catalog call-site coverage and cross-UID containment evidence are merged |
| Catalog descendant trust/race assurance | [#673](https://github.com/chrissherlock/entry/issues/673) | Closed as not planned after #780 completed the supported cross-UID boundary; no general TOCTOU or same-UID/privileged-actor guarantee is claimed |
| Cross-UID trust for runtime-created Catalog descendants | [#780](https://github.com/chrissherlock/entry/issues/780) | Completed and closed; Linux/macOS descendant inspection and destructive-operation preflight are merged |
| Generation-bound Catalog provisioning | [#782](https://github.com/chrissherlock/entry/issues/782) / [PR #792](https://github.com/chrissherlock/entry/pull/792) | Completed and merged; exact-head CI and profiling passed. Cleanup/overwrite fencing remains #783. |
| Catalog provisioning fault-injection completeness | [#805](https://github.com/chrissherlock/entry/issues/805) | Open, non-blocking follow-up for exhaustive per-mutation/process-kill coverage; critical #782 failure/retry boundaries are verified. |
| Catalog storage design | [PR #795](https://github.com/chrissherlock/entry/pull/795) | Documentation PR; a design proposal is not implementation completion |
| ERP tenant identity and exceptional repair evidence | [#642](https://github.com/chrissherlock/entry/issues/642), [#646](https://github.com/chrissherlock/entry/issues/646), [#645](https://github.com/chrissherlock/entry/issues/645) | Ordinary identity verification is implemented in focused slices; #646 defines a tiered Level A/Level B/Level C repair-evidence policy. Level B permits no external digital signature only where independent corroboration, exact current-content binding, explicit weaker-assurance acknowledgement and elevated approval are present. No qualifying Level A/B package or repair implementation is yet established; production repair remains blocked. See devdocs/security/erp-tenant-identity-repair-evidence.md. |
| Production-readiness verification | [#130](https://github.com/chrissherlock/entry/issues/130) | Cross-platform release evidence gate; broader than security alone |
| Hybrid test-suite reorganisation | [#250](https://github.com/chrissherlock/entry/issues/250) | Test infrastructure dependency; does not itself establish security coverage |
| Outbound webhook destination/egress hardening | [#1122](https://github.com/chrissherlock/entry/issues/1122) | Resolved: destination policy enforced at creation and dispatch with public-IP checks, DNS pinning, redirect refusal, strict TLS and host allowlists. #1103 owns subscription create/rotate audit attribution. |
| Application-wide security programme | [#796](https://github.com/chrissherlock/entry/issues/796) | Umbrella tracker for inventory, audit, roadmap and assurance |

Before adding any other issue to this register, verify its current state and scope against GitHub. Do not infer current status from an old audit note.

## 8. Remediation roadmap

Priorities are provisional until the source inventory and risk assessment are complete. A newly discovered critical vulnerability supersedes this ordering.

### Phase 0 — Establish programme controls
- [x] Create umbrella issue #796.
- [ ] Merge and review this global programme document.
- [ ] Establish the source-path/component inventory and link current workstreams.
- [ ] Define a repeatable audit log and evidence register.
- [ ] Confirm supported deployment profiles and security support assumptions.

### Phase 1 — Identity, authority and tenant boundaries
- [ ] Map authentication, session and service-identity flows.
- [ ] Audit permission evaluation, legacy role mapping, capability gating and SoD enforcement.
- [ ] Trace system/book/entity scoping through all sensitive routes and object lookups.
- [ ] Test privilege escalation, object-reference substitution and cross-tenant access.
- [ ] Review bootstrap, recovery and administrator/break-glass paths.

### Phase 2 — High-impact data and transaction paths
- [ ] Audit accounting posting, payment, approval and other irreversible operations.
- [ ] Verify transaction boundaries, idempotency, concurrency and replay behaviour.
- [ ] Audit payroll, employee, banking and tax confidentiality/integrity paths.
- [ ] Review database access, migrations, backups, restore and deletion lifecycle.

### Phase 3 — Untrusted input and browser/API surfaces
- [ ] Build route and middleware inventory.
- [ ] Audit request validation, mass assignment, error handling and resource limits.
- [ ] Audit XSS/HTML/URL sinks, CSP and client-side sensitive-data exposure.
- [ ] Audit archive extraction, uploads, imports, exports and non-Catalog filesystem paths.
- [ ] Audit SQL/command/template/parser/deserialisation boundaries.

### Phase 4 — Platform, integration and operational controls
- [ ] Complete Catalog descendant trust work and broaden filesystem review.
- [ ] Audit secrets, cryptographic lifecycle and transport security.
- [ ] Audit integrations, webhooks, outbox and async consumers.
- [ ] Audit installers, launchers, service permissions, configuration and upgrade paths.
- [ ] Review dependencies, CI permissions, release artifacts and supply-chain controls.
- [ ] Establish monitoring, incident response and recovery runbooks.

### Phase 5 — Module assurance and re-audit
- [ ] Complete module-by-module security reviews using a common checklist.
- [ ] Add adversarial regression coverage for accepted findings.
- [ ] Re-audit changed code and adjacent call paths.
- [ ] Review residual risks and exceptions on a defined cadence.
- [ ] Publish an evidence-based security posture summary.

## 9. Subsystem documents

- Catalog storage hardening — focused filesystem trust, generation-bound provisioning and destructive-operation design, in devdocs/security/catalog-storage-hardening.md. #672, #780 and #782 are completed; #783 owns cleanup/overwrite fencing, and #805 owns additional provisioning fault-injection assurance. The residual threat boundary and verification evidence are summarised at the top of that document.
- ERP tenant identity repair evidence — normative tiered assurance policy for exceptional same-tenant identity repair, in devdocs/security/erp-tenant-identity-repair-evidence.md. Level A independently attested evidence is preferred; Level B independently corroborated evidence may omit a digital signature only with exact current-content binding, explicit weaker-assurance acknowledgement and elevated approval; Level C is rejected. #646 owns source discovery, implementation and verification. No qualifying source or production repair is currently established.
- Additional subsystem documents should be created when a workstream has enough architectural complexity to justify a dedicated specification. Each must link back to this programme and identify its owning issues.

## 10. Architecture decisions and explicit limitations

| ID | Decision / limitation | Rationale and consequence | Review trigger |
|---|---|---|---|
| SEC-ADR-001 | Maintain one global programme with focused subsystem specifications | Provides whole-application visibility without collapsing implementation work into one unmanageable issue | Revisit if programme tracking becomes fragmented |
| SEC-ADR-002 | Separate implementation status from verification status | Prevents source changes or issue closure being mistaken for assurance | Revisit when evidence-state taxonomy changes |
| SEC-LIMIT-001 | Do not claim universal filesystem race elimination from path checks | Path-based validation has limits against sufficiently privileged or same-identity actors; each operation's threat model must state assumptions | Revisit if descriptor-relative/OS-native primitives are introduced |
| SEC-LIMIT-002 | Do not infer coverage from a passing test suite | Tests cover only exercised paths, configurations and platforms | Revisit after coverage mapping and platform evidence |
| SEC-ADR-003 | Exceptional ERP tenant identity repair uses tiered evidence assurance: Level A independently attested; Level B independently corroborated with explicit weaker-assurance acknowledgement and elevated approval; Level C rejected | A mandatory external digital signature would exclude legacy databases without an attestation service, but omitting the signature must not omit independent corroboration, exact current-content binding, tenant/generation checks or fail-closed rejection. Level B is never represented as equivalent to Level A. See devdocs/security/erp-tenant-identity-repair-evidence.md and #646. | Revisit if a qualifying evidence authority/source is established or the repair threat model changes |

New decisions must include context, alternatives considered, rationale, security impact, affected workstreams and review triggers. Accepted exceptions must additionally name an owner, expiry/review date and compensating controls.

## 11. Programme maintenance and reporting

For each completed audit batch:

1. update the relevant inventory row and add exact source paths;
2. add or update the finding/workstream register and link the GitHub issue/PR;
3. update the risk ranking and roadmap dependencies;
4. update subsystem design documents where architecture or assumptions changed;
5. record exact tests, commands, platforms and CI run evidence;
6. distinguish verified controls from residual or unverified risks;
7. identify the next bounded audit batch.

A periodic programme review should check for stale links, closed issues whose evidence is insufficient, newly introduced modules/routes/jobs, changed deployment profiles, unresolved high-risk findings and overdue exceptions.

## 12. Change log

- **2026-12-24:** Initial application-wide programme document created. Establishes the threat model, evidence standard, initial security-surface inventory, workstream map and provisional remediation roadmap. Most application areas remain explicitly unaudited; no application-wide security assurance is claimed.
- **2026-12-26:** Added the ERP tenant identity/exceptional repair security surface and workstream, and recorded SEC-ADR-003. The dedicated policy defines Level A independently attested, Level B independently corroborated (signature optional only with independent sources, exact current-content binding, weaker-assurance acknowledgement and elevated approval), and Level C rejected. No qualifying source or repair implementation is claimed.


### 2026-12-24 — Catalog descendant trust implementation started

The first bounded implementation slice for #780 extracts a Linux object-level trust inspector and routes the existing DATA_DIR directory checks through it. Regular-file ownership, mode and access-ACL checks are now represented in the inspector, with default ACLs restricted to directories. Focused regular-file regression tests have been added. The change is not yet verified by test execution or CI, and does not complete recursive traversal, macOS policy extraction, or destructive-operation preflight. See the Catalog subsystem design document and the #780 tracking issue.


### 2026-12-24 — macOS Catalog object inspection added

The #780 implementation branch includes a macOS object-level inspector alongside the Linux inspector. The macOS ACL policy distinguishes directory-child mutation rights from regular-file content/append/deletion/metadata rights, while preserving the DATA_DIR wrapper and sticky-ancestor boundary. Native macOS ACL execution is now verified under AC-02.4; see the exact environment and full-suite evidence below. Recursive traversal and destructive-operation preflight are implemented; integrated Linux CI remains outstanding.


### 2026-12-24 — Shared Catalog descendant traversal added

Added a platform-neutral, bounded recursive auditor that uses an injected platform object inspector, validates directories before descent, rejects symlinks and unsupported objects, fails closed on incomplete traversal, and returns a frozen metadata manifest. Focused traversal tests were added. This is not yet wired to the Linux/macOS inspectors or destructive Catalog operations; no end-to-end trust or preflight guarantee is claimed. Test execution remains pending.


### 2026-12-24 — Reusable Linux trust context extracted

The Linux object inspector is now backed by an exported per-invocation trust-context factory. It performs service identity, local account, supplementary-group and NSS completeness discovery once, then exposes a reusable object-inspection callback for descendant traversal. The existing DATA_DIR wrapper uses the same context. The generic auditor is not yet connected to a production caller, and destructive-operation preflight remains incomplete.


### 2026-12-24 — CI found and corrected a recursive-auditor test fixture defect

The initial full CI run for the Catalog object-inspector and recursive-auditor changes failed because the non-canonical-root test used `path.join()`, which normalised the alias to the canonical path. The fixture was corrected to use an explicit `/.` suffix. This was a test-fixture defect, not a security-policy change. The initial run remains failed evidence; rerun verification is required before advancing status.


### 2026-12-24 — Sticky-ancestor exception enforced inside inspectors

A review of the extracted object-inspector APIs found that a future caller could otherwise pass the sticky-ancestor exception flag for an arbitrary directory. Linux and macOS inspectors now independently require a root-owned sticky directory at an exact approved temporary-ancestor path, and reject the exception for files or arbitrary directories. Regression tests were added; Linux CI evidence exists for the earlier policy snapshot, while latest integrated Linux CI remains outstanding.


### 2026-12-24 — Preserve existing verifier error contracts

The second CI run found that extracting the macOS object inspector had changed the established error wording for invalid DATA_DIR directory components, causing two existing regression tests to fail. Linux and macOS inspectors now preserve the prior directory-path wording and use separate wording for invalid regular-file objects. The second CI run is failed evidence; rerun is required.


### 2026-12-24 — Catalog destructive preflight must precede logical deletion

A source trace of the Catalog lifecycle originally identified that synchronous `deleteSystem()` could commit Catalog rows before filesystem cleanup. #661 now replaces that request path with a durable deletion-intent transaction: it preflights the complete target manifest before Catalog mutation, retires operational registrations and #648 identities, and persists PENDING #656 jobs plus immutable path-free manifests atomically. The request does not remove tenant files; the #656 worker owns physical cleanup. Restore-overwrite retains its separate preflight-before-write requirement.


### 2026-12-24 — Catalog object-inspector CI verified

The corrected object-inspector and recursive-auditor source/test snapshot at `deac9cb84f775d6076a46991e93b19872593fe90` passed GitHub Actions run [#51420068451](https://github.com/chrissherlock/entry/actions/runs/51420068451): all four Node.js test shards, Playwright browser acceptance, PDF extraction, Tesseract OCR and dependency security audit succeeded. This is Linux CI evidence with mocked macOS policy tests, not native macOS verification. Production Catalog wiring, complete destructive-target preflight and no-partial-mutation tests remain outstanding.


### Catalog descendant trust orchestration — 24 December 2026

The #780 follow-on branch adds `scripts/catalog-storage-trust.mjs`, a platform-aware orchestration primitive that combines the existing Linux/macOS DATA_DIR ancestor verifiers, object inspectors and bounded recursive auditor. It accepts an operation's target list and returns a frozen metadata manifest after inspecting existing ancestors, target files and recursive target directories. Missing leaves are permitted for cleanup targets.

This is an implementation checkpoint only. Production Catalog deletion/reset/restore callers are not wired to it, and complete preflight/no-partial-mutation behaviour is not established. Tests and native macOS verification remain pending. See the Catalog subsystem document for design details and caveats.


The #780 orchestration slice now also includes focused tests for target containment, symlinked ancestors, missing sidecar leaves, recursive target directories, frozen manifests and abort-before-mutation behaviour when a later target is unsafe. The tests are authored but have not yet been executed; no CI or native macOS verification is claimed.


### Catalog operation preflight integration — 24 December 2026

The #780 follow-on branch adds frozen cleanup plans and preflight hooks for system deletion, tutorial reset and restore-overwrite in `src/models/catalog/catalog.js`. Deletion preflight precedes the Catalog transaction; tutorial reset preflights all tutorial systems before executing the first cleanup; restore-overwrite preflights its destination set before context closure and writes. Integration tests assert that a failed deletion preflight preserves Catalog rows/files/listeners and that a late tutorial preflight failure leaves all tutorial targets untouched.

The Catalog factory receives the auditor through `options.storageTrustAuditor`. The normal `src/index.js` startup path now constructs and injects the platform auditor before Catalog open/migration and sets `requireStorageTrust: true`. Direct `createCatalog()` callers that omit the auditor remain outside that production enforcement path. The new ordering tests use injected faulting auditors and do not establish real platform ACL enforcement. Full test execution and native macOS verification remain outstanding. See `devdocs/security/catalog-storage-hardening.md` for detailed design and limitations.


### Production Catalog trust wiring — 24 December 2026

The #780 implementation branch now constructs the platform-aware storage auditor in `src/index.js` before Catalog open/migration and passes it to `createCatalog()` with `requireStorageTrust: true`. Linux bootstrap resolves the effective primary group and checks the service UID; the Linux DATA_DIR verifier reuses the same per-invocation trust context rather than repeating identity enumeration. Fault-injection coverage now includes restore-overwrite in addition to system deletion and multi-system tutorial reset.

This is source-level implementation evidence only. The changes have not been executed in a local runtime, and no CI or native macOS result is claimed. Linux/macOS startup identity compatibility and all affected tests must be verified before security acceptance.


### Documentation consistency note — 24 December 2026

The normal server bootstrap now has source-level wiring for the platform-aware Catalog storage auditor and mandatory destructive-operation preflight. This supersedes earlier notes that production bootstrap injection had not yet been added. The change remains unverified at runtime; direct factory callers without auditor injection are not covered by the production fail-closed setting.


### 2026-12-24 — Catalog exact-manifest control added

The #780 source review found that a frozen manifest and matching count did not prove that every planned destructive path was represented. It also identified ambiguous missing-parent handling and duplicate normalized targets. The #780 follow-on now rejects missing intermediate directories and duplicate normalized paths, records canonical target paths and absent leaves separately, and checks exact immutable target-set coverage at Catalog preflight and execution. Regression tests were added for these cases, including fail-closed behaviour when the cleanup manifest omits planned targets.

This is implementation/test-authorship evidence only; no test execution or CI result is claimed. The absent-target policy remains too broad until callers explicitly distinguish optional sidecars from required DB/directory destinations. No general TOCTOU elimination is claimed.


### 2026-12-24 — Catalog optional-target policy and refreshed preflight

The #780 implementation now distinguishes required targets from explicitly optional paths. Missing final targets are accepted only when included in the caller-supplied optional-target allowlist; the allowlist must be a duplicate-free subset of the complete target set. Present optional targets remain subject to full inspection. The immutable manifest records the exact optional policy and per-entry scope.

Catalog cleanup now treats the Books database and system directory as required, while allowing absent SQLite sidecars, an unprovisioned ERP directory and absent satellite application directories. Existing satellite directory contents are recursively inspected. Restore-overwrite uses equivalent destination-directory roots, avoiding unsafe assumptions about absent nested destination files.

Catalog validation checks exact requested/optional path lists, missing-target subset membership, duplicate and overlap rejection, and scope of ancestor/target/descendant manifest entries. Destructive cleanup and tutorial reset re-audit after closing tenant contexts and before the first deletion; restore-overwrite re-audits after closing its target context and before writing. This is a narrower preflight-to-mutation interval, not a general TOCTOU solution.

Focused unit and integration tests have been added, including an exact-manifest integration path and failure-preservation tests. They remain unexecuted; no test or CI success is asserted.


### 2026-12-24 — Aggregate audit bounds

The auditor now enforces an aggregate object budget across all requested directory roots and inspected ancestors, rather than resetting the budget for each root. It also validates target/depth bounds before traversal, uses linear set-based duplicate detection, and applies DATA_DIR-relative target depth to recursive traversal. Manifest ordering is locale-independent and manifest scope distinguishes ancestors, requested targets and recursive descendants. Tests for aggregate exhaustion and path-depth limits were added but remain unexecuted.

### 2026-12-24 — Review correction: recursive traversal determinism and pre-traversal budget

Review of the #780 implementation found that deterministic final manifest sorting did not guarantee deterministic recursive traversal: child names were still ordered with locale-sensitive String.localeCompare(). It also found that the aggregate object cap was enforced after a recursive root had already been walked with the full per-root limit.

The current follow-up uses locale-independent code-unit ordering during recursive traversal and supplies each new root only the remaining aggregate object budget. Regression tests cover locale-independent traversal and early exhaustion of the aggregate budget. The changes are authored but not executed; acceptance remains pending exact-head CI and native macOS verification.

### 2026-12-24 — Production Catalog factory enforcement

The #780 review identified a direct-factory bypass: `src/index.js` required the platform auditor, but a separate production caller could invoke `createCatalog()` without that bootstrap and without mandatory trust enforcement. The factory now rejects production creation unless both `storageTrustAuditor.auditTargets` and `requireStorageTrust: true` are supplied, and rejects the inconsistent `requireStorageTrust: true`/missing-auditor combination in every environment. It trims and lowercases `NODE_ENV`, matching runtime configuration parsing and preventing case/whitespace variants from bypassing the guard. The guard precedes DATA_DIR creation and database opening. Test/development factory calls remain available outside `NODE_ENV=production`.

A regression test covers fail-closed production factory behaviour and verifies no DATA_DIR is created. This is implementation/test-authorship evidence only; tests have not been executed.

### 2026-12-24 — Pre-creation DATA_DIR ancestor verification

The #780 startup review found that \`src/index.js\` recursively created a missing DATA_DIR before checking the existing parent chain. The bootstrap now verifies the existing parent chain first (Linux system-wide or macOS user-mode policy), then creates only the DATA_DIR leaf with mode \`0700\`; it does not recursively create missing parents. The platform auditor subsequently verifies the new leaf before Catalog open/migration. Failed or incomplete parent verification leaves the requested DATA_DIR absent.

Focused tests cover both platform verifier handoffs, restrictive leaf permissions and no-creation-on-failure. They are authored but not executed; no CI or native macOS result is claimed.

The `createCatalog()` mandatory-trust path now also refuses a missing or non-directory/symlink DATA_DIR instead of recursively creating it. Only the preflight helper may create a missing leaf after verifying the existing parent chain. A regression test covers the no-creation behaviour; it remains unexecuted.

Mandatory-trust `createCatalog()` now also requires the injected auditor's `dataDir` to equal the exact canonical directory being opened. A mismatched auditor/root pair is rejected before the Catalog database is created; a regression test covers this. It remains unexecuted.

## Catalog startup and migration entrypoint assurance — 24 December 2026

A caller audit for #780 found that guarding `createCatalog()` and wiring the auditor into `src/index.js` did not cover the separately exported `openOrMigrateCatalog()` entry point. The migration opener previously created DATA_DIR recursively before invoking the guarded factory; on legacy migration paths it could create migration state and working/backup artifacts before the factory rejected missing production trust options.

The #780 branch now adds an opener-level production guard before filesystem mutation, requires an already verified existing canonical DATA_DIR and matching auditor, audits the complete existing tree before migration, validates the root manifest, and applies restrictive umask for migration-created files. The normal application bootstrap supplies these prerequisites. Direct production opener calls without them fail closed.

**Evidence status:** source and regression tests are authored on PR #801; no execution or CI evidence exists for this change yet. The production migration path must remain *implemented / unverified* until focused tests and final integrated CI pass. Native macOS verification remains separate. This is a Catalog storage assurance finding tracked under #780, not a separate duplicate issue.
### Catalog storage audit capacity assurance — 24 December 2026

The #780 source review identified a fixed recursive-audit budget of 100,000 objects and maximum depth of 128. Books attachments are capped at 10 MiB each and 20 per journal entry, but those local limits do not establish a global Catalog storage-object ceiling. No approved deployment workload profile or Linux/macOS traversal benchmark currently supports the selected audit bounds.

AC-15 now tracks workload inventory, approved baseline/large/boundary profiles, cross-platform duration/resource benchmarks, and an evidence-based default/configuration policy with boundary tests. Until this evidence exists, the configured traversal bounds are resource-protection defaults only; they are not a claim of adequate capacity for every legitimate deployment.
#### Initial Catalog storage workload inventory

The initial #780 inventory maps the Catalog DB and sidecars, per-system Books DBs, nested Books attachments, per-system ERP roots, 12 shared satellite application directories, and backup/legacy-migration artifacts. Books attachments are limited to 10 MiB per file and 20 per journal entry; the reviewed `createSystem()` path does not impose a Catalog system-count limit. The cleanup auditor recursively inspects shared satellite directories, so one system operation may scan files belonging to other systems.

This inventory is partial and does not establish a global Catalog object/file ceiling. The current 100,000-object and depth-128 audit defaults remain unvalidated against approved deployment profiles. AC-15 owns completion of the inventory, workload approval, cross-platform benchmarking and evidence-based limit selection.
### Restore-as-new filesystem destination assurance — 24 December 2026

The #780 caller audit found that restore-as-new was not covered by the restore-overwrite preflight. Its previous implementation could recursively remove an existing attachment destination and remove sidecars before writing the new system's ERP/satellite files, without first auditing the existing Catalog storage tree or rejecting stale target collisions.

The #780 branch now audits the existing DATA_DIR before restore-as-new, rejects all pre-existing target directories/files/sidecars, uses exclusive file creation, and creates missing directories non-recursively beneath previously audited parents. It no longer deletes attachment destinations or sidecars in new-restore mode. Mandatory-trust `createCatalog()` also strengthens the process umask to at least `0077` before creating Catalog directories.

**Evidence status:** source, tests and subsystem/global documentation are authored on PR #801. Tests remain unexecuted; no CI or native macOS result is claimed. The new restore path must remain implemented/unverified until the integrated test suite passes.
#### Restore-as-new rollback and publication ordering

Follow-up review now tracks newly created files and directories during restore-as-new, so rollback removes only paths created by the current attempt. It does not remove a destination merely because that path was absent during preflight. ERP/satellite files are written before the Catalog system row is published. This is authored implementation with tests pending execution; path-based same-UID/privileged race limitations remain.
### Direct Catalog factory root-audit enforcement — 24 December 2026

The direct `createCatalog()` entrypoint previously checked for a mandatory auditor and exact DATA_DIR binding but did not call the auditor before creating Catalog directories and databases. The #780 branch now requires a complete frozen DATA_DIR root manifest at factory entry before umask changes or any Catalog storage creation/opening. The migration opener still audits before legacy migration, and the factory re-audits after migration before opening the Catalog.

A regression test verifies that a failed factory root audit leaves Catalog DBs, systems/backups directories and diagnostics storage absent. Existing trusted factory integration tests use a valid root manifest. Execution remains pending.
### Catalog system creation and full-data clone destination assurance — 24 December 2026

The #780 source audit found that new system creation did not reject stale system directories/attachment roots before `createDatabase()` recursively created/opened destinations. Full-data cloning similarly used recursive directory creation and non-exclusive file copies, then recursively removed the selected target tree on failure.

Mandatory-trust `createSystem()` and full-data `cloneSystem()` now audit the existing DATA_DIR tree before destination writes, reject existing target directories/databases/sidecars/attachment roots, create directories one component at a time beneath verified parents, and use exclusive DB/file creation. Rollback is limited to tracked files and directories created by the current operation. Structure-only cloning inherits the new-system path; de-identified clones omit source attachments and full-unmasked clones copy validated attachment trees.

Regression coverage has been added for failed root audit, stale target preservation, and successful trusted de-identified/full-unmasked clones. Existing tests cover attachment symlink rejection. Execution remains pending; no CI or native macOS result is claimed. Path-based operations do not eliminate same-UID or privileged-actor races.
### ERP and satellite module provisioning destination assurance — 24 December 2026

The #780 follow-up caller audit found additional Catalog writes beyond Books creation: `attachErpStoreToContext()` opens/creates the per-system ERP database, and `provisionErpModules()` opens/creates satellite DBs in shared application directories. The initial system preflight did not include the ERP DB or initial satellite targets, and direct module provisioning had no root trust preflight before `getSystemContext()` and module openers.

New system creation now includes the ERP DB/sidecars and initially provisioned satellite DBs/sidecars in its trust and collision preflight, and exclusively reserves each new database. Direct module provisioning audits DATA_DIR before opening contexts, validates existing database objects, safely reserves missing ERP/satellite DBs, and tracks created files/directories for rollback. Existing trusted module DBs remain reusable for idempotent repeat provisioning.

Regression coverage has been added for stale satellite target refusal, root-audit failure before satellite creation, successful missing-DB provisioning, repeat-provisioning data preservation, partial reservation rollback, missing-Books refusal and lazy-context audit failure before Books/sidecar mutation. The user confirms that the subsequent full macOS `npm test` suite passed after the required-leaf fixture correction; terminal pass/skip counts and exact tested SHA were not supplied. This is user-run macOS full-suite evidence, not Linux CI or native Linux host-policy evidence. Linux-only host-policy tests remain to be exercised in Linux CI.
#### Full-data clone ERP storage

Full-data cloning now includes the new ERP GUID directory and `erp.db`/sidecars in its destination trust and collision preflight. The ERP DB is reserved exclusively before `attachErpStoreToContext()` opens it; rollback closes the cloned ERP handle and removes only tracked files/empty directories. Integration coverage asserts that a trusted clone has its ERP DB.
#### Lazy tenant context-open enforcement

`getSystemContext()` now audits tenant storage before opening Books databases or creating attachment directories. It rejects a missing Books DB instead of recreating it, and ensures the ERP DB path is trusted/reserved before lazy ERP opening. `attachErpStoreToContext()` also preflights its own lazy-open path for callers that already hold a Books context. Failure closes partial handles and rolls back operation-created ERP files/directories.
### Promotion and restore safety-backup destination assurance — 24 December 2026

Pre-promotion backup files now require a complete DATA_DIR trust manifest and verified backup parent, then use exclusive owner-only creation rather than a normal overwrite-capable write. Restore-overwrite rejects a colliding pre-restore backup before closing the target and copies with exclusive destination semantics. Deterministic collision tests preserve sentinel backup files; test execution remains pending.
### Catalog startup directory and setup-token assurance — 24 December 2026

Startup creation of `systems/` and `backups/` now uses non-recursive component creation beneath the audited DATA_DIR. First-run setup-token creation now audits the root/parent, refuses an existing destination, and uses exclusive owner-only file creation. A collision regression asserts that an operator-owned token is preserved.
#### First-run setup-token removal assurance

Before completing setup, the token path is checked against the DATA_DIR trust manifest and must be a regular non-symlink file. Root and file identity, ownership/mode and content digest are captured and rechecked before unlinking. A replaced or modified token is not deleted. A regression test proves a symlink replacement cannot cause deletion of its external target.
### Restore-overwrite directory recreation assurance — 24 December 2026

Restore-overwrite now recreates attachment, ERP and satellite directories component-by-component beneath the refreshed trust manifest instead of recursive mkdir. Existing attachment roots, files, DBs and sidecars are revalidated as non-symlink expected object types before replacement; missing destinations use exclusive creation. New-restore rollback is limited to tracked files and empty directories.

### Catalog object-inspection result integrity — 24 December 2026

Catalog trust-manifest construction now fails closed unless each Linux/macOS object inspection returns an explicit `verified: true` attestation. Arbitrary objects or missing/malformed results can no longer be interpreted as successful security inspection. Both recursive descendant traversal and complete destructive-operation target auditing enforce this contract; regression tests cover null, undefined, empty, unrelated and negative attestation results. Execution evidence remains pending for the current PR head.

#### Destructive cleanup composition regression — 24 December 2026

Added mandatory-trust integration coverage connecting the explicit inspector-attestation contract to the existing Catalog cleanup lifecycle. A negative attestation for a planned Books database must abort before Catalog metadata, the database file, or deletion listeners are changed. This is trust-preflight coverage only; durable cleanup jobs, retry/recovery, path reuse fencing and generation binding remain owned by their separate dependency issues. Test execution remains pending.

### AC-32.4 — Catalog trust/lifecycle evidence boundary — 24 December 2026

PR #801 head `c8c1adc2b24c025732e444cf3ec853014515434e` contains the explicit `verified: true` inspector-attestation enforcement and the negative-attestation cleanup-composition regression. This is source/test-authorship evidence only. The exact-head pull-request workflow query returned no runs and the combined commit status returned no statuses; no local test execution or native macOS environment was available in this review. The PR is stacked on a non-`main` base, for which the documented workflow triggers do not schedule CI. Missing CI is not a passing result.

The #780 scope verifies its own trust-audit and destructive-operation preflight boundary only. #672/#673 retain tenant containment and symlink-race ownership; #656/#657/#661 retain durable cleanup/recovery and transactional deletion-intent ownership; #659/#783 retain path reuse and generation-fencing ownership. None of those dependency guarantees is promoted to verified by #780. Required evidence remains focused Linux tests, integrated CI on a CI-triggering branch, and native macOS tests. No general TOCTOU elimination is claimed.

### 2026-12-24 — Catalog trust implementation test-run defects and remediation

The first user-run `npm test` on the PR #801 implementation branch exposed a malformed regular-expression literal in the Catalog storage trust module, preventing the module and its integration test from parsing. The source literal has been corrected. The run also exposed a test portability defect: Linux host-policy tests were executed on macOS despite the production verifier's intentional Linux-only guard. Those tests now skip on non-Linux hosts while the explicit cross-platform refusal test remains active. A Catalog path assertion now compares canonicalized temporary paths to accommodate macOS `/var` aliases.

The same run reported missing `express` imports. This indicates dependencies were not installed in the test checkout; `npm ci` against the repository lockfile is required before interpreting the full-suite result. The fixes are committed to the PR #801 branch, but require a fresh focused/full test run. No acceptance gate is marked VERIFIED from this first run. These defects are recorded here because they affected the security-hardening implementation and its regression evidence; dependency installation and platform-specific execution remain distinct from application correctness.

### 2026-12-24 — Cleanup fixture canonicalisation after macOS test run

The follow-up focused test output showed five cleanup-test failures. Four were caused by fixtures passing a non-canonical temporary DATA_DIR (`/var/...`) to an auditor that `createCatalog()` correctly requires to be bound to the canonical path (`/private/var/...` on this macOS host). The fifth was the corresponding cleanup target assertion comparing a non-canonical expected database path against canonical paths supplied to the auditor. The shared cleanup-test temporary-directory helper now resolves each created directory with `fs.realpathSync()`, preserving the production exact-binding requirement and aligning target assertions. These are fixture corrections only; the test group must be rerun before treating the failures as resolved or verifying any gate.


### 2026-12-24 — Full-suite macOS fixture portability follow-up

The subsequent full user-run `npm test` completed with 1,029 tests: 906 passed, 92 failed and 31 were skipped. The failure list was concentrated in temporary-directory fixtures across Catalog backup/restore, change-package promotion, new-system/clone, cleanup, descendant/storage trust, legacy-data migration/copy, runtime/deployment switching, service access, systemd migration and external-data-directory validation. The common failure mode was that macOS `os.tmpdir()` paths were supplied through the `/var` alias while the hardened filesystem checks correctly reject symlinked/non-canonical ancestors; the tests now canonicalize freshly-created temporary roots with `fs.realpathSync()`. The AC-32 cleanup regression fixtures also now create the required `apps` ancestor before exercising the negative inspector-attestation path, so the test reaches the intended trust failure rather than failing earlier on an incomplete fixture tree. These changes are test-harness portability corrections; production canonical-path and fail-closed checks have not been relaxed. The full suite has not yet been rerun against these corrections, so no gates are promoted to VERIFIED and the overall verified count remains 10/179 (5.6%).


### 2026-12-24 — Full-suite macOS follow-up and regression-fixture corrections

The next user-run full `npm test` completed with 1,029 tests: 988 passed, 10 failed and 31 were skipped. The uploaded log did not print the tested Git commit SHA, so this result is recorded as user-run macOS evidence but not attributed to an exact commit. It is not a passing run.

Review of the ten failures identified test-fixture and assertion assumptions exposed by the expanded preflight coverage: the backup test referenced an internal `backupsDir` property that is not part of the Catalog API; several fault-injection tests used absolute auditor callback counts even though system creation/context opening now perform additional legitimate audits; the setup-token tests skipped the explicit first-run initialisation step; the cleanup negative-manifest test began returning its malformed manifest during system creation rather than deletion; the optional-sidecar test omitted its required database fixture; and the aggregate-limit assertion expected wording different from the descendant auditor's actual error.

Regression tests have been corrected to assert the intended operation boundary: restore/clone failure injection is activated only after fixture setup; repeated complete target-set audits are checked by target-set identity rather than brittle global callback totals; setup-token tests explicitly initialise the first-run token; cleanup manifest failure is activated immediately before deletion; the backup directory is resolved from the canonical DATA_DIR; and trust-auditor fixtures/assertions now match their documented required/optional-target and aggregate-limit contracts. No production trust enforcement or canonical-path check was relaxed.

These corrections are authored on PR #801 branch head `b8572ebb6122fb749b78947e259a32a589ae7803` across the Catalog backup/restore, new-system/clone, cleanup and storage-trust tests. They have not yet been executed. The exact-head workflow query returned no runs and the commit-status list was empty; this stacked PR's non-`main` base does not trigger the repository's current PR CI workflow. Rerun the focused and full macOS suites, capture the exact SHA/environment, and obtain integrated Linux CI before promoting any additional gates. Verified progress remains 10/179 (5.6%).


### 2026-12-24 — Near-clean full macOS suite and required-leaf test correction

The latest user-run full `npm test` completed with 1,029 tests: 997 passed, 1 failed and 31 were skipped (12,611 ms). The remaining failure was `test/scripts/catalog-storage-trust.test.js:146`, “requires explicit optional-target classification for absent leaves”. The test fixture itself wrote `required.db` and then incorrectly expected auditing that existing file to throw “required destructive target is missing”. Production behaviour was correct; the negative assertion was testing the wrong path. The regression now uses a separate, deliberately absent `missing-required.db` for the required-leaf rejection, while retaining the existing `required.db` for the subsequent optional-WAL classification case. No production trust logic was changed or weakened.

Correction committed on PR #801 branch as `5a88b08c8bb608691e5badc848f71014c8f0fc96`. This test fix has not yet been rerun. The 997 passing tests and 31 skips are recorded as user-run macOS evidence only; the remaining failure means the suite is not yet passing. Do not promote gates on this run. Verified progress remains 10/179 (5.6%). Rerun the focused storage-trust test and full suite against the corrected commit, recording the exact tested SHA and environment.


### 2026-12-24 — Full macOS test suite passes after required-leaf fixture correction

The user confirms that the subsequent full `npm test` run completed with all tests passing after commit `5a88b08c8bb608691e5badc848f71014c8f0fc96` corrected the required-missing-leaf regression fixture. This supersedes the prior 1,029-test result with one failure. The confirmation did not include the terminal summary (pass/skip counts) or an explicit tested SHA, so those details are not inferred. The branch head at the time of this record is `0dadf7c0e90ed9d43d8bc0927f6e74d2e5198c5c`; confirm the tested SHA against the local checkout before attributing exact evidence. This is user-run full-suite evidence, not Linux CI or independent native-platform review. No acceptance gates are promoted until the exact run summary/SHA/environment are recorded and integrated Linux CI is completed; verified progress remains 10/179 (5.6%).


## 2026-12-24 — AC-02.4 macOS filesystem trust policy verification scope

The #780 AC-02.4 review records the current macOS object policy: root/current-process-UID ownership; no symlink or wrong object type; no other-write mode bit; group-write only for the explicitly trusted `admin` or `wheel` group; and a root-owned sticky-directory exception only for approved `/private/tmp` and `/private/var/tmp` ancestors. ACL allow ACEs are evaluated separately for directories and regular files. The policy recognizes inherited ACEs, rejects dangerous mutation grants to untrusted principals, and fails closed on malformed, unknown, incomplete or uninspectable ACL/group information. It does not rewrite existing ownership, modes or ACLs.

The subsystem record `devdocs/security/catalog-storage-hardening.md` now documents the exact permission classes and residual limits. Existing macOS policy unit tests use injected filesystem/command adapters. Three additional Darwin-only host tests have been authored to exercise actual `chmod +a` ACLs and `ls -le` output, including an inherited regular-file ACE. They have not yet been run. The user's earlier full macOS `npm test` pass predates these tests and was not accompanied by exact tested SHA or terminal summary; it cannot verify them. AC-02.4 remains IMPLEMENTED / UNVERIFIED until the focused native tests and full suite are rerun with exact commit SHA, macOS version, Node/npm versions, and results recorded. This does not imply Linux host-policy verification or general TOCTOU elimination.


### 2026-12-24 — AC-02.4 native macOS ACL verification evidence

The user-run focused Darwin ACL tests passed on macOS, exercising actual directory, regular-file and inherited regular-file ACEs with `chmod +a` and `ls -le`. The full `npm test` suite passed on exact PR #801 commit `e49062be22e2d89ee1073140afd775c761b821f7`: 1,032 tests / 11 suites, 1,001 passed, 0 failed, 0 cancelled, 31 skipped, 0 todo; 12,575.696958 ms. Environment: macOS 27.2.1, Node.js v26.15.0, npm 11.21.3. AC-02.4.1–.4.4 are VERIFIED and the macOS AC-02 policy acceptance is complete. This is native macOS evidence only; it does not establish Linux-native host-policy verification, integrated Linux CI, or general TOCTOU elimination.


### 2026-12-24 — AC-03.4 recursive object-type and fail-closed verification

The shared Catalog storage auditor uses `lstat` object classification, validates each directory before enumerating descendants, inspects regular files individually, rejects symlinks and unsupported/special objects, and treats metadata, enumeration, traversal-budget and inspector-attestation failures as failed preflight rather than partial success. Focused recursive-auditor regressions are in `test/scripts/catalog-storage-trust.test.js`; the Linux focused regression snapshot passed in CI run [#51420068451](https://github.com/chrissherlock/entry/actions/runs/51420068451). The full macOS suite also passed on exact PR #801 code commit `e49062be22e2d89ee1073140afd775c761b821f7`: 1,032 tests / 11 suites, 1,001 passed, 0 failed, 0 cancelled, 31 skipped, 0 todo; 12,575.696958 ms, on macOS 27.2.1 / Node.js v26.15.0 / npm 11.21.3. The subsystem document's previously stale implementation-status rows have been reconciled. AC-03.4 is VERIFIED. Integrated Linux CI against the final combined branch and broader path-race dependencies remain outstanding; no general TOCTOU elimination is claimed.


### 2026-12-24 — AC-04 no-repair and operator-remediation contract

The #780 Linux/macOS object inspectors and Catalog trust auditors are read-only: they inspect metadata, ACL output and directory entries but do not change ownership, mode bits or ACLs. Unsafe, malformed or uninspectable objects abort the requested operation; they are not silently repaired and retried. Path-specific errors identify the failed object/policy class where available. Operator remediation is documented as an explicit, narrowly scoped administrative action after identifying the owning component and intended service/group policy; recursive chmod/chown or blind ACL replacement is not recommended. Regression coverage asserts that an unsafe later target aborts preflight while pre-existing earlier/later file contents and mode/UID/GID metadata remain unchanged. The new metadata-preservation assertions require a fresh test run before their gate is VERIFIED. This is a no-repair contract, not a claim of general TOCTOU elimination.


### 2026-12-24 — Catalog no-repair regression verification (AC-04.3)

The user confirms successful execution of both the focused `node --test test/scripts/catalog-storage-trust.test.js` regression and full `npm test` suite in a detached worktree pinned to PR #801 commit `04365c3f50914bd154113d984f1d0e422367bb0a`. The new regression verifies that pre-existing file contents and mode/UID/GID remain unchanged when a later unsafe target causes preflight rejection. Exact terminal totals, duration and OS/Node/npm versions were not provided and are not inferred. This is user-run macOS evidence, not native Linux host-policy verification or integrated Linux CI. It does not establish general TOCTOU elimination or protection against same-UID/root/privileged actors.

### Catalog factory hostile-umask regression — 24 December 2026

The #780 branch adds an isolated child-process regression for direct mandatory-trust `createCatalog()` use. The child script explicitly calls `process.umask(0o000)` before dynamically importing Catalog modules, then inspects actual `systems/`, `backups/` and Catalog database modes and checks that the factory raises the effective process umask to at least `0077`. This deliberately establishes the hostile umask inside the child rather than relying on an unsupported child-process spawn option. This is runtime filesystem evidence rather than a source-order assertion. The regression is authored but **not yet executed**; native Linux service-manager and macOS launchd integration remain separate platform/deployment verification requirements.

### Direct Catalog entrypoint umask coverage — 24 December 2026

The #780 branch now protects non-mandatory-trust direct factory and migration-opener calls as well as the mandatory production path. Both non-mandatory branches apply umask `0077` before recursively creating DATA_DIR. New isolated child-process coverage explicitly sets each child process umask to `000` before dynamically importing the modules, runs both entrypoints, and inspects actual root, `systems/`, `backups/` and Catalog DB modes. The regression is authored but **not yet executed**; no runtime acceptance is claimed.

The hostile-umask runtime regression now extends beyond the Catalog root: it creates a tenant and provisions Books, ERP, attachment and satellite-module storage, then checks actual directory and database modes. It expects `0700` directories and `0600` Catalog/tenant/ERP/satellite database files. The test remains unexecuted; no acceptance is inferred from authored coverage.


### Hostile-umask test harness correction — 24 December 2026

Review found that the runtime regression had passed `umask: 0o000` to `spawnSync()`, which is not a supported way to configure a child process umask. The tests now explicitly call `process.umask(0o000)` inside each child script before dynamically importing the Catalog modules and assert the returned prior mask is zero. The tests remain unexecuted; this correction improves test validity but does not itself verify runtime modes.


### Verification provenance correction — 24 December 2026

The previously recorded user confirmation that the focused runtime-umask test and full `npm test` passed was subsequently clarified: those commands were run from the `main` worktree, not the #801 feature-branch worktree. Main was at `f9e9e3731e4dcfd3dd80f02a36828ba11485b12c`; #801 was at `a692fc39fe3a60a1696b70db1b7649484e940e82`. The successful main-branch run is not evidence for the feature-branch hostile-umask regression or implementation. AC-05.6 and AC-06.3 remain IMPLEMENTED / UNVERIFIED pending execution from the #801 branch. No runtime verification is claimed by this record.


### Hostile-umask test assertion correction — 24 December 2026

The first feature-branch execution exposed a test-harness assertion error: `process.umask(0o000)` returns the *previous* process umask, which on the user's macOS host was decimal 18 (`0o022`), not the newly set value. The child scripts now call `process.umask(0o000)` and then read the active mask with `process.umask()` before importing Catalog modules. This verifies that the child actually runs with umask `000`. The two runtime regressions and full suite must be rerun on the updated branch head; no runtime acceptance gate is promoted by the correction.

### 2026-12-24 — Hostile-umask coverage extended to legacy migration

A new child-process regression in `test/scripts/catalog-runtime-umask.test.js` creates a legacy `ledger.db` fixture, deliberately starts with umask `000`, invokes `openOrMigrateCatalog()`, and inspects the resulting Catalog tree. It asserts owner-only modes for directories and regular files, including the Catalog database and published pre-split backup. The test is authored on the #801 feature branch but has not yet been executed; no runtime verification is claimed. The subsystem hardening document now distinguishes the existing direct-factory/opener evidence from this pending migration test.

### 2026-12-24 — Legacy migration umask regression fixture correction

The first feature-branch run of the legacy migration hostile-umask test failed in the first-run setup-token path because the token destination already existed. The failure occurred before filesystem-mode assertions and does not establish a permissions defect. The test now disables setup-token file creation for this isolated migration-mode scenario (`writeSetupTokenFile: false`) so it can verify the migration's own Catalog/backup/tenant filesystem outputs without coupling to the separate setup-token lifecycle. The corrected regression at `4cb78ec3d2b91e88953382fb57494926846b0f83` awaits focused and full-suite reruns; no acceptance gate is promoted.


### 2026-12-24 — AC-05 Catalog creation-contract verification reconciled

This entry supersedes the earlier AC-05 umask notes in §§9–10 and the chronological entries below that state the hostile-umask tests or legacy migration regression are still pending. The first migration-test run did fail before mode assertions because first-run setup attempted to create an already-existing `.first-run-setup-token`; the fixture now passes `writeSetupTokenFile: false` so migration storage-mode verification is isolated from setup-token lifecycle coverage.

Source review confirms the canonical launcher and direct Node entrypoint establish restrictive umasks before persistent Catalog creation. Direct `createCatalog()` and `openOrMigrateCatalog()` entrypoints strengthen umask to at least `0077`; mandatory-trust paths first require the exact canonical DATA_DIR and a complete frozen root trust manifest, then change process umask and proceed. Non-mandatory direct paths strengthen umask before creating a missing DATA_DIR. Failure-path tests cover missing production trust configuration, absent/unverified DATA_DIR, wrong auditor binding and unsafe root audit; the migration failure cases assert that no migration marker, snapshot or backup is written and that the original legacy DB remains unchanged.

The user confirms that `node --test test/scripts/catalog-runtime-umask.test.js` and the full `npm test` suite both passed locally on exact #801 feature-branch HEAD `ffe7e9fd350e1f14d7bf8b524a8ff83fbfdc64de`. The hostile-umask tests exercise direct mandatory/non-mandatory factory and opener calls, tenant/Books/ERP/attachment/satellite storage, and a real legacy `ledger.db` migration under umask `000`, inspecting resulting directories/files including the published pre-split backup. The migration test disables setup-token creation only to isolate that separate lifecycle. This is user-run local macOS evidence, not GitHub Actions CI. Exact totals, duration and OS/Node/npm versions were not supplied and are not inferred.

AC-05.1 implementation, AC-05.2 fail-closed behaviour and AC-05.3 regression coverage are VERIFIED. Both security documents have been reconciled, but AC-05.4 remains IMPLEMENTED / UNVERIFIED until the user supplies the macOS, Node.js and npm versions for the exact tested environment. AC-05 therefore remains 14/15 execution gates verified; its parent outcome is not yet accepted. This does not establish native Linux host-policy verification or integrated Linux CI, and it does not claim protection against same-UID/root/privileged actors or general elimination of path-based TOCTOU races.


### AC-32 current-head review addendum — 24 December 2026

At PR #801 head `b1c6890ff07b51288b02aead6ee6ce78b266763f`, source review confirms both trust auditors require explicit `verified: true`. The operation-target auditor regression at `test/scripts/catalog-storage-trust.test.js` rejects a false attestation for an intermediate directory before inspecting later path components. The recursive auditor regression at `test/scripts/audit-catalog-descendant-trust.test.js` rejects a false attestation for a nested directory before enumerating it and confirms its sentinel file remains unchanged.

The mandatory-trust cleanup composition regression at `test/integration/catalog/system-cleanup.test.js` exercises the real `auditCatalogStorageTargets()` path. A false attestation for the planned Books database must abort `deleteSystem()` while the Catalog row and database remain present and the deletion listener remains uncalled. These tests are authored and source-reviewed, but neither the focused tests nor the full suite have been executed on this current head. AC-32.2 and AC-32.3 therefore remain IMPLEMENTED / UNVERIFIED. The exact-head GitHub Actions query returned zero workflow runs and the combined status query returned zero statuses. PR #801 remains draft and stacked on the non-`main` PR #800 branch; no CI success is implied. AC-32.4 documentation records the boundary between #780 trust/preflight and the separate containment, race, durable cleanup and generation-fencing dependencies. No general TOCTOU elimination is claimed.


### AC-32 current-head follow-up — 24 December 2026

At PR #801 head `be89c8b08855045bce313bb07063d52e367a1d60`, the Catalog operation-target and recursive descendant auditors require explicit `verified: true` inspector attestations. Tests reject false attestations on an intermediate target directory before later components are inspected and on a nested recursive directory before it is enumerated; the recursive regression also preserves its sentinel. A mandatory-trust `deleteSystem()` integration test exercises the real auditor and proves a negative Books-database attestation leaves the Catalog row and database present and does not notify deletion listeners.

Source review additionally confirms tutorial reset preflights all plans and refreshes all trust manifests before the first deletion. Restore-overwrite audits before and after target-context closure, validates the exact manifest and backup collision, and creates its safety backup exclusively before replacing regular-file targets. Existing regressions cover preflight-failure preservation, exact post-close revalidation and backup-collision sentinel preservation.

**Linux execution evidence:** Run [#51467222751](https://github.com/chrissherlock/entry/actions/runs/51467222751) executed code/test snapshot `be89c8b08855045bce313bb07063d52e367a1d60` (run marker `9c268bdb510bb994b8e5fcc3c5902179ae480add` adds only a CI documentation marker). All four Node.js test shards passed: 1,037 tests, 1,030 passed, 0 failed and 7 skipped on GitHub-hosted Ubuntu 24.04 with Node v26.13.1. Logs confirm the new auditor-attestation and mandatory-trust cleanup-composition regressions passed, together with the existing cleanup/reset/restore preflight and revalidation regressions. PDF text extraction, Tesseract OCR and dependency-audit jobs passed. The overall workflow failed in the separate Playwright job because its configured webServer process exited with code 1 before browser tests began; this is not represented as a full CI pass. AC-32.2 and AC-32.3 are VERIFIED for the tested code/test snapshot. Native macOS verification remains separate. The frozen trust manifest is a metadata snapshot; path-based revalidation narrows but does not eliminate TOCTOU races. Tenant containment/race work remains with #672/#673, durable cleanup/deletion lifecycle with #656/#657/#659/#661, and generation fencing with #783.


### AC-32 Linux CI verification update — 24 December 2026

The Playwright startup failure was traced from its diagnostic artifact to a missing disposable DATA_DIR parent (`.tmp`); Linux trust verification correctly failed closed on the absent ancestor. Production checks were not weakened. `scripts/playwright-server.sh` now creates only the parent directory with mode 0700, leaving DATA_DIR leaf creation and auditing to Entry. A new `test/scripts/playwright-server.test.js` regression confirms the parent mode and that the leaf is not pre-created.

Corrected code/test snapshot `bb4e5f897ab16a7f0e18bd97782ba49c9957075b` passed complete Linux CI run [#51468681976](https://github.com/chrissherlock/entry/actions/runs/51468681976), triggered on marker commit `6229a399df18e32420548b8dbb55c3dda1f011a0` (documentation-only marker). All jobs passed: four Node shards (1,038 tests, 1,031 passed, 0 failed, 7 skipped), PDF text extraction, Tesseract OCR, dependency audit and Playwright browser acceptance (6/6). Environment: GitHub-hosted Ubuntu 24.04, Node v26.13.1. The new Playwright bootstrap regression passed. AC-32.2 and AC-32.3 are VERIFIED for this tested snapshot. AC-32.4 remains open pending exact native macOS execution evidence for the current code/test snapshot. The frozen trust manifest is a metadata snapshot; path-based revalidation does not eliminate general TOCTOU races.


### AC-06 runtime-mode acceptance evidence — 24 December 2026

**VERIFIED on native macOS.** The user ran the full `npm test` suite at exact PR #801 HEAD `1aa00f23bf96697dc9be9bee4673bc9c29adc4a0`: 1,038 tests across 11 suites, 1,007 passed, 0 failed, 31 skipped, 0 cancelled, 0 todo (13,229.05175 ms). Environment: macOS 27.2.1, Node.js v26.15.0, npm 11.21.3. The suite includes isolated hostile-umask child-process regressions that explicitly establish umask `000` and inspect actual filesystem modes across mandatory-trust and non-mandatory Catalog factory/opener paths, tenant and module provisioning, and legacy migration. It also executes fail-closed trust-preflight regressions and source-order checks for launcher/server boundaries. This is user-run native macOS evidence, not GitHub Actions CI. Native Linux service-manager behaviour and general path-based TOCTOU elimination are not claimed.


### AC-06 runtime-mode acceptance evidence — 24 December 2026

**VERIFIED on native macOS.** The user ran the full `npm test` suite at exact PR #801 HEAD `1aa00f23bf96697dc9be9bee4673bc9c29adc4a0`: 1,038 tests across 11 suites, 1,007 passed, 0 failed, 31 skipped, 0 cancelled, 0 todo (13,229.05175 ms). Environment: macOS 27.2.1, Node.js v26.15.0, npm 11.21.3. The suite includes isolated hostile-umask child-process regressions that explicitly establish umask `000` and inspect actual filesystem modes across mandatory-trust and non-mandatory Catalog factory/opener paths, tenant and module provisioning, and legacy migration. It also executes fail-closed trust-preflight regressions and source-order checks for launcher/server boundaries. This is user-run native macOS evidence, not GitHub Actions CI. Native Linux service-manager behaviour and general path-based TOCTOU elimination are not claimed.


### AC-07 verified-root traversal — 24 December 2026

The Catalog security contract requires canonical, trusted root validation before descendant traversal. `createCatalogStorageTrustAuditor()` validates the canonical DATA_DIR and its platform-specific external ancestor chain before returning the production auditor. The shared operation auditor rechecks canonical DATA_DIR identity and target containment, and validates intermediate directory ancestors before reaching targets. The recursive walker validates the root's canonical path and obtains explicit successful object-inspector attestation for the root before enumerating it; each nested directory is likewise inspected before descent. Unsafe, missing, malformed, uninspectable, symlinked, special-object or unenumerable states fail closed, and partial traversal cannot authorize mutation. A new direct-root negative regression asserts that failed root attestation causes zero directory enumerations and preserves a sentinel. Existing coverage exercises canonical-root rejection, unsafe nested directories, symlinks, unsupported objects, inspector failures, enumeration failures and traversal bounds. The new direct-root regression and the full integrated Linux CI run passed. GitHub Actions run [#51470072056](https://github.com/chrissherlock/entry/actions/runs/51470072056), exact run head `f44ebfeade90a086d24d0ce06e9cfe55405cd5ab`, tested the same production code and test tree as PR #801 commit `0e74e69e1b1c5dc79c11272d5f3dff0b3de0415a`; the run head differs only by a temporary CI-trigger marker file outside production code/test. All eight jobs passed: four Node shards (1,039 tests, 1,032 passed, 0 failed, 7 skipped), PDF text extraction, Tesseract OCR, dependency audit and Playwright browser acceptance. The direct-root rejection regression passed in shard 1. Environment: GitHub-hosted Ubuntu 24.04, Node.js v26.13.1. AC-07 verification is complete for the platform-neutral traversal implementation; the previously recorded full native macOS suite at `1aa00f23bf96697dc9be9bee4673bc9c29adc4a0` remains applicable because no platform-specific inspector code changed. This is path-based checking, not a guarantee against same-UID or privileged-actor races.


## AC-08 — Recursive destructive-tree coverage (24 December 2026)

Catalog destructive cleanup target plans include the complete system directory (and nested attachments), ERP directory, satellite-app directories, Books DB and SQLite sidecars. `auditCatalogStorageTargets()` delegates directory targets to the bounded recursive `auditCatalogDescendants()` walker, which explicitly verifies each directory before enumeration and independently inspects every regular file. Symlinks, special objects, malformed/negative inspector attestations, incomplete enumeration and traversal-bound exhaustion fail closed. Regression coverage and full Linux CI run [#51470072056](https://github.com/chrissherlock/entry/actions/runs/51470072056) verified the integrated source/test snapshot `f44ebfeade90a086d24d0ce06e9cfe55405cd5ab` on Ubuntu 24.04 / Node v26.13.1: 1,039 tests, 1,032 passed, 0 failed, 7 skipped; all eight jobs passed. This remains path-based protection and does not claim general TOCTOU elimination.


## AC-09 — Missing-path semantics (24 December 2026)

`auditCatalogStorageTargets()` validates each intermediate path component with `lstatSync()` and explicit directory trust attestation before handling descendants. A missing intermediate directory fails closed unless that directory is itself an explicit, duplicate-free optional target in the complete operation target list. This narrow exception supports operations such as restore that must recreate a planned directory: the absent directory is recorded in the immutable manifest before its descendants are considered, and is revalidated before publication. Every descendant target beneath it must also be explicitly optional; a missing required descendant or an unlisted missing ancestor still fails closed. An absent final target is likewise permitted only when its normalized path is explicitly present in the `optionalTargets` subset. Existing optional targets are still inspected; optional classification is not an inspection bypass. The immutable manifest separately records requested target paths, optional paths and permitted missing targets. Regression tests cover unlisted missing-intermediate rejection, explicitly optional missing directory ancestors and descendants, optional missing final leaves, required missing-leaf rejection, inspection of present optional leaves, duplicate normalized optional paths and optional targets outside the complete plan.

Full Linux CI run [#51470072056](https://github.com/chrissherlock/entry/actions/runs/51470072056) passed all eight jobs on source/test snapshot `f44ebfeade90a086d24d0ce06e9cfe55405cd5ab` (GitHub-hosted Ubuntu 24.04, Node v26.13.1): 1,039 tests, 1,032 passed, 0 failed, 7 skipped; PDF extraction, Tesseract OCR, dependency audit and Playwright passed. The AC-09 source/test tree is included in that snapshot; later PR #801 changes are documentation-only. This verifies the shared missing-path policy and does not replace native platform inspector verification.


## AC-10 — Exact operation target set (24 December 2026)

The shared trust auditor requires canonical `DATA_DIR`, normalizes every target, rejects outside-root paths and duplicate normalized paths, and requires the optional-target set to be a duplicate-free subset of the complete target set. The immutable Catalog cleanup plan enumerates the system directory, ERP directory when present, every configured satellite-app directory, Books DB and SQLite sidecars; the optional subset is frozen separately. `hasCompleteStorageTrustManifest()` checks exact target and optional-set equality against that immutable plan, requires every non-missing planned target to be inspected, restricts missing targets to explicitly optional paths, and rejects unplanned target entries or descendants outside planned directory roots. The exact plan is re-audited before and after closing the system context. Regression tests cover outside-root targets, normalized duplicates, out-of-plan optional targets, omitted manifest targets and exact-plan revalidation.

Full Linux CI run [#51470072056](https://github.com/chrissherlock/entry/actions/runs/51470072056) passed all eight jobs on source/test snapshot `f44ebfeade90a086d24d0ce06e9cfe55405cd5ab` (GitHub-hosted Ubuntu 24.04, Node v26.13.1): 1,039 tests, 1,032 passed, 0 failed, 7 skipped; PDF extraction, Tesseract OCR, dependency audit and Playwright passed. The AC-10 source/test tree is included in that snapshot; subsequent PR #801 changes are documentation-only. This evidence does not claim general TOCTOU elimination.


## AC-11 — Optional-target policy (24 December 2026)

The shared Catalog storage auditor normalizes the complete target set and optional subset against canonical DATA_DIR, rejects duplicate normalized paths in either list, and rejects optional paths not present in the complete operation plan. An absent final target is permitted only when explicitly classified optional; absent required targets fail closed. Existing optional targets are not exempt from trust checks: they pass through the same object-inspection policy as required targets and are represented in the inspected manifest. Optional and missing paths are recorded separately in frozen manifest arrays. Catalog cleanup passes its immutable optional subset for both preflight and post-close refresh, while complete-manifest validation checks exact optional-set equality and allows missing entries only for explicitly optional targets. Regression tests cover missing required targets, missing optional sidecars, out-of-plan optional paths, duplicate normalized optional paths and inspection of present optional targets.

Full Linux CI run [#51470072056](https://github.com/chrissherlock/entry/actions/runs/51470072056) passed all eight jobs on source/test snapshot `f44ebfeade90a086d24d0ce06e9cfe55405cd5ab` (GitHub-hosted Ubuntu 24.04, Node v26.13.1): 1,039 tests, 1,032 passed, 0 failed, 7 skipped; PDF extraction, Tesseract OCR, dependency audit and Playwright passed. The AC-11 source/test tree is included in that snapshot; subsequent PR #801 changes are documentation-only. This evidence does not claim general TOCTOU elimination.


## AC-12 — Manifest scope (24 December 2026)

The shared Catalog storage auditor records inspected intermediate directories as `ancestor`, each requested target root as `target`, and recursively enumerated content beneath requested directory roots as `descendant`. Recursive directory roots are inspected before descendants are admitted. Complete-manifest validation rejects malformed or duplicate entries, requires every non-missing requested target to be inspected, limits missing entries to explicitly optional targets, verifies ancestor relationships against requested targets, and permits descendants only beneath a requested directory root. Regression coverage asserts the three scope labels for an inspected ancestor, requested system directory, nested attachment file and requested Books database, with additional recursive traversal, depth and aggregate-object-budget tests.

Linux CI [#51470072056](https://github.com/chrissherlock/entry/actions/runs/51470072056) passed all eight jobs on snapshot `f44ebfeade90a086d24d0ce06e9cfe55405cd5ab` (GitHub-hosted Ubuntu 24.04, Node v26.13.1): 1,039 tests, 1,032 passed, 0 failed, 7 skipped; PDF extraction, Tesseract OCR, dependency audit and Playwright passed. The shared auditor, Catalog validator and regression-test file have identical Git blob SHAs at the tested snapshot and PR #801 head `ccc65ae20f0345dc9f61e9fc35e0b677c4e6e063`. This evidence does not claim general TOCTOU elimination.


## AC-13 — Manifest validation (24 December 2026)

The shared auditor returns a frozen manifest, frozen sorted target/optional/missing arrays and individually frozen entries. Catalog validation checks frozen structures and object counts; exact normalized target and optional sets; duplicate-free paths; allowed object types and scope values; missing-path uniqueness and optional-only membership; coverage of every non-missing target; and ancestor/descendant containment. Destructive cleanup validates the immutable plan at preflight, reruns the auditor after closing the tenant context, and validates the refreshed manifest again at execution. Tutorial reset preflights every plan before mutation and refreshes each before execution. Restore-overwrite validates its destination manifest before closing the context and revalidates after close before replacement. Regression coverage includes frozen structures, omitted targets, optional-set tampering, scope validation, and preflight/post-close failure paths that preserve Catalog rows and files.

Linux CI [#51470072056](https://github.com/chrissherlock/entry/actions/runs/51470072056) passed all eight jobs on snapshot `f44ebfeade90a086d24d0ce06e9cfe55405cd5ab` (GitHub-hosted Ubuntu 24.04, Node v26.13.1): 1,039 tests, 1,032 passed, 0 failed, 7 skipped; PDF extraction, Tesseract OCR, dependency audit and Playwright passed. The relevant Catalog source, shared auditor, unit test and integration test blobs at PR #801 head `8291e7113e20b0e802e5e2d91022fffe9aafd4ff` match the tested snapshot. Path-based revalidation narrows race windows but does not eliminate all TOCTOU races.


## AC-14 — Bounded traversal and deterministic ordering (24 December 2026)

The operation auditor validates safe-integer object/depth bounds and rejects malformed limits or target lists larger than the object budget. Target path depth is calculated relative to canonical DATA_DIR before traversal. One aggregate object budget is shared across all target roots: each recursive audit receives only the remaining budget, and the walker checks its count and depth before inspecting the next object. Duplicate normalized targets and optional targets are detected with `Set`; manifest entries are indexed by path in a `Map`. Directory entries and final manifest paths use explicit UTF-16 code-unit comparison rather than locale-sensitive collation. Regression tests exercise aggregate limits across separate roots, exact cutoff before an over-budget inspection, target-depth rejection, oversized target lists and locale-independent traversal (the test makes `String.prototype.localeCompare` throw and confirms traversal still succeeds).

The recursive walker, shared auditor and both regression-test files have identical Git blob SHAs at PR #801 head `0d8b4c6e61d057ddb09fb3e0e7882c6e793e0ed7` and Linux CI snapshot `f44ebfeade90a086d24d0ce06e9cfe55405cd5ab`. Linux CI [#51470072056](https://github.com/chrissherlock/entry/actions/runs/51470072056) passed all eight jobs (GitHub-hosted Ubuntu 24.04, Node.js v26.13.1): 1,039 tests, 1,032 passed, 0 failed, 7 skipped; PDF extraction, Tesseract OCR, dependency audit and Playwright passed. This does not claim general TOCTOU elimination.


## AC-15 — Approved deployment-scale profiles (24 December 2026)

The maintainer approved the following representative workloads for Catalog storage-trust benchmarking. These profiles are workload targets, not measured performance claims.

| Dimension | Baseline | Large target | Boundary |
|---|---:|---:|---:|
| Catalog systems | 100 | **5,000** | 10,000 |
| Total filesystem objects | 25,000 | **1,000,000** | 2,000,000 |
| Attachment files (included in total objects) | 10,000 | **500,000** | 1,000,000 |
| Average attachments per system | 100 | 100 | 100 |
| Maximum relative directory depth | 16 | **32** | 64 |

Total filesystem objects include directories, Books databases, SQLite sidecars, ERP databases, satellite-module databases, attachments and other files inspected by the trust audit. Attachment counts are a subset of the total, not additive. Per-file and per-journal-entry attachment rules remain application-level constraints and are not aggregate filesystem limits.

The proposed large-profile audit objective is 10 seconds or less on reference hardware whose CPU, memory, storage and OS details are recorded with the benchmark. This is not an established performance result. Benchmark both supported Linux and macOS environments and record traversal duration and peak memory. For the boundary profile, establish a separate upper time budget or require clean rejection at the configured object limit. Exercise just-below, exact-limit and just-above cases; an interrupted or over-budget traversal must never yield an accepted partial manifest. AC-15.6 profile approval is complete; platform benchmarks (AC-15.7) and evidence-based defaults/operator bounds (AC-15.8) remain outstanding. Existing 100,000-object and 128-component limits are not thereby validated against these profiles.


### 2026-12-24 — Catalog deployment benchmark must include ACL subprocesses

AC-15.7 source review found that production trust auditing is not merely a filesystem walk: Linux invokes `getfacl` per inspected object and macOS invokes `ls -lde` per inspected object. Benchmarking must exercise the actual platform inspector and include subprocess count, elapsed time and peak RSS. Mocked-inspector or walker-only measurements are not representative. The approved one-million-object large profile and two-million-object boundary profile have not yet been benchmarked on either platform; the 10-second large-profile objective is not an achieved result. Preserve fail-closed policy while investigating performance, and select/raise limits only after recorded Linux/macOS measurements.


### 2026-12-24 — Catalog workload inventory (AC-15.5)

The Catalog storage inventory includes the Catalog DB and SQLite sidecars, per-system directories and Books DBs/sidecars, attachment trees, ERP roots/DBs/sidecars, 12 satellite app directory names and their per-system databases, backup/promotion/pre-restore artifacts, the first-run setup-token file, and SQLite snapshots staged under the OS temporary directory. Books attachments are limited to 10 MiB per file and 20 per journal entry. The shared trust auditor defaults to 100,000 inspected objects and depth 128. No global system count, per-system or aggregate attachment count, ERP/module descendant count, backup count or total DATA_DIR object quota was identified. These limits are not a validated deployment-capacity envelope; AC-15.7/15.8 benchmark and policy work is tracked in #803.


### AC-15.1–AC-15.4 — current bounded-policy implementation and verification (24 December 2026)

The current shared trust-audit policy retains a maximum of 100,000 inspected objects and maximum depth of 128. These are defensive fail-closed bounds, not validated deployment-capacity figures. The operation auditor validates object/depth limits, shares one aggregate object budget across all requested roots, and stops before inspecting an object beyond the configured budget. The recursive walker rejects invalid limits, missing required targets, unsafe ancestors, symlinks, unsupported filesystem objects, failed or non-explicit inspector attestations, enumeration errors, and depth/object-budget exhaustion. A partial or interrupted traversal cannot produce an accepted complete trust manifest.

Regression coverage exercises aggregate object limits across roots, the exact inspection cutoff, and depth/target boundaries in `test/scripts/catalog-storage-trust.test.js`. Linux CI run [#51470072056](https://github.com/chrissherlock/entry/actions/runs/51470072056) passed all eight jobs on Ubuntu 24.04 / Node.js v26.13.1 (1,039 tests, 1,032 passed, 0 failed, 7 skipped). Native macOS full-suite evidence at exact code/test SHA `1aa00f23bf96697dc9be9bee4673bc9c29adc4a0`: 1,038 tests, 1,007 passed, 0 failed, 31 skipped; macOS 27.2.1 / Node.js v26.15.0 / npm 11.21.3. These results verify the current bounded fail-closed policy and its regression coverage only. They do not demonstrate that the current bounds accommodate the approved large or boundary deployment profiles; AC-15.7/.8 benchmarking and evidence-based limit selection remain tracked in issue #803.

### AC-16.1–AC-16.8 — mutation-target coverage and restore-as-new verification (24 December 2026)

Source review of `src/models/catalog/catalog.js` (Git blob `b3700afc7f5b05e199a98d7bff845a0a30ff707d`) confirms the restore plan covers the Books database and SQLite sidecars, pre-restore backup destination, attachment root and extracted attachment paths, ERP database and sidecars, and satellite database destinations and sidecars. Restore-overwrite builds the complete target set, audits it before closing the target context, repeats the audit after closure, validates the refreshed manifest, checks existing destinations for regular non-symlink object types, and uses exclusive creation for a previously absent safety-backup path. Promotion and restore backup destinations use exclusive creation/copy semantics.

Restore-as-new performs a complete DATA_DIR root audit before its first Catalog filesystem write when mandatory trust is enabled. It enumerates the new system directory, Books DB and sidecars, attachment root, ERP directory/database/sidecars, and each satellite database/sidecar as collision targets. Any pre-existing destination is rejected without deleting stale content. New directories are created one component at a time beneath directories present in the verified manifest or created by the current operation; new Books, attachment, ERP and satellite files use exclusive creation. Rollback tracks operation-created files and directories rather than recursively adopting or deleting pre-existing paths.

Regression coverage in `test/integration/catalog/catalog-backup-restore.test.js` (Git blob `53dbb4232162a0e5545f88799e41d52dcbd259bf`) includes a mandatory-trust backup/restore round trip covering Books data, attachment bytes and satellite DB data; restore-as-new root-audit failure preservation; stale destination collision preservation; restore-overwrite preflight failure preservation; post-close revalidation of the same target set; and pre-restore backup collision preservation. `test/integration/catalog/catalog-restore-path-preflight.test.js` (Git blob `1400e623eb2cd220f9fd211739dde709e2086ec4`) adds malicious attachment-path and module DB/sidecar symlink preflight regressions. Both test files and the Catalog implementation have identical Git blob SHAs at native macOS tested commit `1aa00f23bf96697dc9be9bee4673bc9c29adc4a0` and Linux CI snapshot `f44ebfeade90a086d24d0ce06e9cfe55405cd5ab`. Native macOS full-suite evidence: 1,038 tests, 1,007 passed, 0 failed, 31 skipped; macOS 27.2.1 / Node.js v26.15.0 / npm 11.21.3. Linux CI run [#51470072056](https://github.com/chrissherlock/entry/actions/runs/51470072056) passed all eight jobs on Ubuntu 24.04 / Node.js v26.13.1 (1,039 tests, 1,032 passed, 0 failed, 7 skipped; PDF, OCR, dependency audit and Playwright also passed).

AC-16.1–AC-16.8 are verified against the recorded source and test snapshots. AC-16.9 remains open: although the current source implements component-by-component recreation and object-type rechecks for restore-overwrite, a focused regression proving the post-removal directory-recreation behaviour and its failure preservation is still required. No general TOCTOU elimination is claimed.

**AC-16.9 regression authored (24 December 2026; execution pending):** Added `Issue #780 AC-16.9: restore-overwrite recreates removed attachment and satellite directories component-by-component` to `test/integration/catalog/catalog-backup-restore.test.js` (commit `0fc1ea1edae5daa9961413e0fa2a0921a7753e76`). The test creates a trusted backup containing a nested attachment and Leasing DB, removes the target attachment tree and optional satellite destination directory, performs restore-overwrite, and asserts nested attachment bytes, recreated attachment parents, recreated satellite DB/directory, and restrictive directory mode. No GitHub Actions run or local execution result is available yet; AC-16.9 remains IMPLEMENTED / UNVERIFIED until the focused test and relevant suite pass.

**AC-16.9 verification update (24 December 2026):** The focused restore-overwrite regression in `test/integration/catalog/catalog-backup-restore.test.js` passed on PR #801 HEAD `136eaeabf60360aa8cf1cea1a8aba44fabf1a8c7` (test blob `3fb8660a16be7319fc637485dcf02c6123a1118e`). User-run command: `node --test test/integration/catalog/catalog-backup-restore.test.js`; 7 tests, 7 passed, 0 failed, 0 skipped, 0 cancelled, 0 todo; 801.331292 ms. The focused case verifies nested attachment parent recreation and byte preservation after overwrite removes the old tree, plus recreation of the satellite directory/database and private directory mode. This is local test evidence; OS/runtime versions were not supplied and no new CI run is claimed. AC-16 is now 9/9 verified and its parent acceptance is complete.

### AC-17 — System deletion and tutorial reset (24 December 2026)

The current #801 source review confirms immutable cleanup target planning, exact trust-manifest validation, fail-closed initial and post-close audits, and ordering that places deletion preflight before Catalog-row mutation, deletion notifications and filesystem cleanup. Tutorial reset audits and refreshes every selected tutorial system before the first deletion. The executor uses the same plan and removes per-system satellite DBs/sidecars without recursively deleting shared application directories.

Focused regressions are present for preflight and refresh failures, preservation of rows/files/listeners, exact manifest coverage, optional targets, multi-system tutorial ordering and inspector-attestation rejection. Their execution on the current code/test SHA is still pending; do not mark AC-17 verified from source review alone. This work remains limited to trust preflight and cleanup ordering. Durable cleanup/recovery, path-reuse fencing and generation claims remain owned by #656/#657/#659/#661/#783; path-based checks do not eliminate all TOCTOU races.

### AC-17 focused native macOS regression evidence (24 December 2026)

User-executed on exact branch HEAD `1e5f15a8e5183f003831171bfdeb401d7820f09f` after a successful fast-forward pull. Command: `node --test test/integration/catalog/system-cleanup.test.js`. Result: 14 tests, 14 passed, 0 failed, 0 skipped, 0 cancelled, 0 todo; 833.018667 ms. The run includes the AC-17 regression proving deletion of one system removes only its satellite DB while preserving another system's DB, WAL, shared directory and Catalog row. It also exercises initial preflight failure preservation, malformed/incomplete manifest rejection, post-close refresh failure preservation, multi-system tutorial preflight/refresh ordering, successful cleanup and malformed inspector attestation. User supplied macOS runtime/OS versions were not included, so no version details are asserted. This is focused native test evidence only; no full-suite or new CI pass is claimed.

AC-17.1.1, AC-17.1.2 and AC-17.2.1 are source-review verified. AC-17.2.2 and AC-17.3.1 through AC-17.3.3 are supported by the focused passing regression suite and source review. AC-17.4.2 documentation/dependency boundary is recorded here and in the global security program. AC-17.4.1 is verified by the user-confirmed local full CI pass on exact executable source/test SHA `1e5f15a8e5183f003831171bfdeb401d7820f09f`; full-suite totals and runtime-version strings were not supplied, so they are not inferred. The AC-17 parent is accepted (12/12 gates verified).


**AC-17.4.1 verification update (24 December 2026):** User confirms the local CI/full verification run passed on native macOS with the worktree at exact HEAD `1e5f15a8e5183f003831171bfdeb401d7820f09f`, matching `origin/fix/780-catalog-storage-trust-orchestration`. The focused cleanup suite on that same SHA passed 14/14 tests (0 failed, 0 skipped/cancelled/todo; 833.018667 ms). The full local CI pass is recorded as user-confirmed; its detailed full-suite totals, duration and OS/Node/npm version strings were not supplied in the confirmation and are not inferred. This is local macOS evidence, not GitHub Actions. The current PR #801 head is documentation-only after this executable source/test SHA. AC-17.4.1 is VERIFIED. Linux-native host-policy verification and the separately tracked lifecycle/generation-fencing work remain distinct. The path-based checks narrow but do not eliminate TOCTOU races.


**AC-17 parent acceptance (24 December 2026):** All implementation, failure-handling, regression and verification/documentation gates are verified. The immutable cleanup plan is reused across initial audit, post-close refresh and execution; deletion/reset preflight precedes Catalog-row mutation, notifications and filesystem cleanup; focused native macOS tests passed on exact source/test SHA `1e5f15a8e5183f003831171bfdeb401d7820f09f`. AC-17.1–AC-17.4 and AC-17 parent outcome are accepted. This does not claim durable cleanup/recovery, path-reuse blocking or generation fencing; those remain with #656/#657/#659/#661/#783. Path-based revalidation narrows but does not eliminate TOCTOU races.


### AC-18 — Tutorial reset (24 December 2026)

Tutorial reset constructs an immutable cleanup plan for every selected tutorial system and completes the initial trust preflight for every plan before closing any context. It then closes each target context and refreshes that plan's trust manifest while assembling the complete execution list. The full list must be prepared before the first system is deleted. A failure during either the initial preflight pass or the post-close refresh pass aborts before deletion begins, preserving all selected Catalog rows and their filesystem targets. The operation then executes the same plans and accepted manifests.

Regression coverage in `test/integration/catalog/system-cleanup.test.js` includes a late initial-preflight failure, a late post-close-refresh failure, and a successful two-system reset that asserts both systems and their Books databases still exist through the final refresh and are removed only after all four audits complete. The successful multi-system regression and the source comment clarifying per-target close/refresh ordering were added on PR #801; execution remains pending on the updated code/test head. AC-18 is therefore IMPLEMENTED / UNVERIFIED pending focused native macOS execution and applicable full verification. AC-17's previously recorded 14/14 run predates this additional regression and is not evidence that the new test passes. Durable cleanup/recovery, path-reuse blocking and generation fencing remain with #656/#657/#659/#661/#783. Path-based revalidation narrows but does not eliminate TOCTOU races.


**AC-18 focused native macOS verification (24 December 2026):** User pulled PR #801 through exact HEAD `ef988ee9c56988461b8d835eb03b997369a9abe9` and ran `node --test test/integration/catalog/system-cleanup.test.js`. All 15 tests passed; 0 failed, skipped, cancelled or todo; duration 919.328333 ms. This includes the successful two-system tutorial-reset regression, which confirms both systems and Books databases remain present through the final post-close trust refresh and are removed only after the full preflight/refresh sequence. The run verifies the expanded focused cleanup suite on the exact source/test SHA. Full-suite totals, duration and OS/Node/npm versions were not supplied and are not inferred; broader AC-18.4.1 verification remains open. This is native local macOS evidence, not GitHub Actions. No general TOCTOU elimination is claimed.


**AC-18 integrated CI verification (24 December 2026):** User confirmed that CI passed on exact commit `ef988ee9c56988461b8d835eb03b997369a9abe9`. This is the same executable source/test commit on which the expanded native macOS cleanup suite passed 15/15 (0 failed/skipped/cancelled/todo; 919.328333 ms). CI is recorded as user-confirmed for this exact commit; no workflow URL, job breakdown, or additional environment details were supplied, so none are inferred. Combined with the focused regression evidence and completed documentation, AC-18.4.1 and AC-18.4 are VERIFIED. The implementation's path-based revalidation narrows but does not eliminate TOCTOU exposure; durable cleanup, generation fencing and deletion-lifecycle guarantees remain owned by their linked workstreams.


### AC-19 — Restore-overwrite trust ordering (24 December 2026)

Source review of `src/models/catalog/catalog.js` (current branch blob `2b18333bbb61f24155fe3241085528c1804f301a`) confirms restore-overwrite builds a complete immutable restore target plan covering Books DB/sidecars, the pre-restore backup destination, attachment paths, ERP DB/sidecars and satellite destinations. It audits the complete set before closing the target context, rejects an existing backup destination, closes the context, then audits and validates the same set again before creating the pre-restore backup or replacing/removing destination data. The backup copy uses exclusive creation; existing Books and sidecar objects are rechecked for safe object type before replacement/removal.

Focused regressions in `test/integration/catalog/catalog-backup-restore.test.js` (current branch blob `3fb8660a16be7319fc637485dcf02c6123a1118e`) cover failed preflight preserving the target row/database/listener state and preventing backup creation, exact target-set revalidation after context closure, and pre-existing backup-name collision preservation. These tests are authored and the test file matches the earlier native macOS restore-suite evidence recorded under AC-16, but the current Catalog source blob differs from that earlier tested source snapshot. No current-head execution or CI result is claimed for AC-19. AC-19.1–AC-19.3 therefore remain IMPLEMENTED / UNVERIFIED; AC-19.4 documentation is updated here and in the subsystem document. Run the focused restore suite against the current branch head before promoting any gate. Path-based revalidation narrows but does not eliminate TOCTOU races.


### AC-20 — Destructive cleanup no-partial-mutation evidence (24 December 2026)

Catalog system deletion and tutorial reset build immutable cleanup plans and audit the complete target set before mutation. Deletion closes the tenant context and refreshes the same target manifest before the Catalog transaction, deletion notifications or filesystem removal. Tutorial reset prepares and refreshes every selected system's plan before executing the first deletion. Exact-manifest validation rejects missing required targets, duplicate/overlapping or out-of-plan entries, incorrect optional-target classification and unverified object-inspector results. These are path-based checks and revalidation: they narrow but do not eliminate TOCTOU races, and do not replace the separately tracked durable cleanup/recovery and generation-fencing workstreams.

Regression coverage in `test/integration/catalog/system-cleanup.test.js` includes late-target preflight rejection, incomplete and tampered manifests, post-close refresh failure, multi-system tutorial preflight/refresh ordering, successful all-target refresh before deletion, negative inspector attestation, and an outside-DATA_DIR sentinel. The sentinel test also asserts that every planned cleanup target is beneath DATA_DIR and that the sentinel bytes, Catalog row and Books database remain unchanged after the injected failure. The complete focused suite passed on native macOS at PR #801 executable source/test HEAD `122f33dc48f6b26729b5f0ce045c70a38cd6d801`: 16 tests, 16 passed, 0 failed/cancelled/skipped/todo; 960.588166 ms. This is focused native macOS evidence, not a claim of a new full-suite or Linux CI run.


### AC-21 — Exact cleanup plan and residual object-identity boundary (24 December 2026)

System deletion and tutorial reset execute only the paths held by the immutable cleanup plan. The plan freezes its target arrays; the mandatory-trust path validates the canonical, duplicate-free target and optional-target sets, requires exact target coverage, rejects missing required targets and out-of-plan/overlapping manifest entries, and requires frozen per-object records with valid scope/type. The same plan is audited before and after tenant-context closure. The refreshed manifest is passed to execution, where exact plan/manifest completeness is checked again before any cleanup path is used. Execution does not derive additional deletion paths from untrusted manifest data.

The manifest is a path-and-metadata snapshot, not a descriptor-relative capability: the implementation does not pin each inspected inode/file ID with an open descriptor through deletion. The accepted residual-risk rationale for the stated cross-UID threat model is the enforced permission boundary on every relevant ancestor, target and recursively removed descendant. The Linux policy rejects untrusted owners, other-writable objects, and group-writable objects unless complete local account/group enumeration proves the group is not shared with an untrusted UID; incomplete NSS/group data fails closed. The macOS policy rejects untrusted owners and other-writable objects, permits group mutation only for the explicitly trusted `admin`/`wheel` groups, and rejects untrusted named-user/group and `everyone` mutation ACEs, including inherited grants. With those checks intact, an ordinary untrusted UID should not have the directory-entry or object-write rights needed to replace or alter the audited cleanup targets between the post-close audit and path-based execution. The approved sticky temporary-directory ancestor exception is constrained to the documented system temporary ancestors and does not make DATA_DIR or a cleanup leaf writable by other users.

This is a threat-model argument based on the inspected ownership/mode/ACL state, not an atomic kernel guarantee. Root/privileged actors, the Entry process UID, trusted administrative principals, privilege escalation, external filesystem changes and same-UID compromise are outside this boundary. Path-based operations retain residual race exposure; no general TOCTOU elimination or stable object-identity binding is claimed. If the threat model expands to concurrent trusted/privileged actors or requires protection against same-UID compromise, descriptor-relative/no-follow operations and stable object identity must be reconsidered.

Regression coverage in `test/integration/catalog/system-cleanup.test.js` exercises exact target-set re-auditing before and after context closure, exact required/optional target classification, incomplete and tampered manifest rejection, post-close audit failure preservation, and successful multi-system reset only after all audits complete. Native macOS focused evidence on executable source/test HEAD `122f33dc48f6b26729b5f0ce045c70a38cd6d801`: 16/16 passed, 0 failed/cancelled/skipped/todo; 960.588166 ms. This evidence is focused native macOS testing, not a new full-suite or Linux CI result.


### AC-22 — Production startup and migration-opener trust ordering (24 December 2026)

The supported server entrypoint `src/index.js` sets restrictive process umask before runtime storage work, resolves the effective service identity, verifies/creates a missing DATA_DIR leaf only after its existing parent chain is checked, constructs the platform-aware storage auditor for the canonical root, and passes that auditor with `requireStorageTrust: true` into `openOrMigrateCatalog()`. Linux startup verifies real/effective UID consistency and resolves the primary service group before trust setup. The DATA_DIR helper does not recursively create unverified intermediate parents; the new leaf is created owner-only.

The exported migration opener independently enforces the production trust requirement at function entry, before directory creation, migration-state markers, snapshots, backups or other writes. Mandatory-trust mode requires an existing non-symlink canonical DATA_DIR and an auditor bound to that exact root, audits the complete existing DATA_DIR tree before reading legacy data or creating migration artifacts, validates the frozen root manifest, and strengthens umask to owner-only before migration writes. Missing-root, mismatched-auditor and unsafe-existing-root paths fail closed. The migration opener's non-mandatory compatibility path also strengthens umask before creating its DATA_DIR.

AC-22 source/test verification was executed as part of the user-run full native macOS suite at commit `1aa00f23bf96697dc9be9bee4673bc9c29adc4a0`: 1,038 tests across 11 suites; 1,007 passed, 0 failed, 31 skipped, 0 cancelled, 0 todo; 13,229.05175 ms; macOS 27.2.1, Node.js v26.15.0, npm 11.21.3. The AC-22-specific source and test blobs are byte-identical between that tested commit and the current #801 branch: `src/index.js` `4d2de057bebb6f6f523fffc71830e82edcbe503d`; `src/models/catalog/migrate-to-catalog.js` `5795df4dfab33ad160a9cbbfb04ebbc39fbe29b1`; `scripts/catalog-storage-trust.mjs` `c7ebe57983eaecb6dc7e902e95ed5c0170319eb4`; `test/scripts/catalog-storage-trust.test.js` `5b3547e5117a238b3c1e6badc7109f6e8bede128`; and `test/scripts/catalog-runtime-umask.test.js` `f8927c635aa1c95311aa7e7116ac20fa4b734f6d`. The tests cover Linux/macOS parent-verification ordering, owner-only DATA_DIR creation, failure leaving the leaf absent, production migration refusing a missing root, unsafe legacy-tree rejection before marker/snapshot/backup creation, exact auditor binding, root-manifest validation and owner-only migration umask. The exact full-suite run is at the earlier commit; no new full-suite run on the later #801 head is claimed. This verification does not establish native Linux service-manager behaviour or eliminate path-based TOCTOU races.


## Exact-manifest auditor and direct-factory verification — 24 December 2026

The user executed the focused native macOS Catalog trust and cleanup regression batch against PR #801 executable source/test HEAD `b3cf716f536b8a40e004be962dc00f5154d704d0`. The combined run reported 41 tests, 41 passed, 0 failed, 0 cancelled, 0 skipped and 0 todo (976.660417 ms). Coverage includes exact target manifests, optional/missing leaves, normalized duplicates, ancestor/target/descendant scope, outside-root and symlink rejection, aggregate multi-root object budgets, target/depth bounds, explicit inspector attestation, Catalog cleanup ordering, and direct-factory production-mode normalization, missing-root refusal, auditor-root binding and root-audit-before-storage-creation.

This is user-run native macOS focused evidence, not a full-suite or GitHub Actions CI result. Mocked Linux/macOS handoff tests do not establish native Linux host-policy verification. The current 100,000-object/depth-128 defaults remain defensive rather than measured deployment capacity; benchmark and evidence-based limit policy remain tracked under AC-15.7/.8 and issue #803. The path-based approach does not claim general TOCTOU elimination.


### 2026-12-24 — Native macOS Catalog destructive-operation integration verification

The user ran the combined Catalog integration batch on exact PR #801 HEAD `bf261745f03a6afa4c44e81a775e92f552b4ae79`:

```sh
node --test \
  test/integration/catalog/system-cleanup.test.js \
  test/integration/catalog/catalog-tutorial-reset.test.js \
  test/integration/catalog/catalog-backup-restore.test.js
```

Result: 24 tests, 24 passed, 0 failed, 0 cancelled, 0 skipped, 0 todo; 1,058.348458 ms. The run covered system cleanup and tutorial reset, including complete preflight before mutation, outside-root sentinel preservation, failed post-close refresh, all-targets-before-first-delete ordering, exact/optional manifest enforcement and preservation of unrelated business systems. Backup/restore coverage included round-trip DB/attachments, restore-as-new root-preflight and stale-destination preservation, restore-overwrite preflight preservation, post-close exact-manifest revalidation, pre-restore backup collision preservation, and component-by-component recreation of removed attachment/satellite directories. The standalone tutorial-reset suite also verified that only tutorial databases are removed and real business systems are preserved.

This is focused user-run native macOS evidence on the exact branch HEAD above; it is not a full `npm test` run, GitHub Actions CI, or native Linux host-policy verification. Path-based revalidation narrows the preflight-to-mutation interval but does not eliminate general TOCTOU races. Durable cleanup/recovery, deletion-intent and generation/path-reuse fencing remain with their separately tracked dependency issues.


## AC-28 — Final Linux CI verification (2026-12-24)

Full GitHub Actions CI passed on hosted Linux against PR #801 executable/documentation snapshot `db826c8248d59375a42f813d6f9d95e9b0f7c5c4`: [workflow run #51481502709](https://github.com/chrissherlock/entry/actions/runs/51481502709). All eight jobs succeeded: four Node.js test shards (1,043 tests: 1,036 passed, 0 failed, 7 skipped), Playwright browser acceptance smoke tests, Tesseract OCR integration (2 tests), PDF extraction integration (1 test), and dependency security audit (0 vulnerabilities). This validates the hosted Linux CI matrix only; it does not establish native macOS execution or native Linux service-manager behaviour, and it does not eliminate TOCTOU races.


## Final PR-head Linux CI rerun — 2026-12-24

Full GitHub Actions CI run [#51481697508](https://github.com/chrissherlock/entry/actions/runs/51481697508) passed against exact PR #801 head `83bd9b0f70ced4db1ec41f1cad5fb438392b68a4`. All eight jobs succeeded: four Node.js shards (1,043 tests: 1,036 passed, 0 failed, 7 skipped), Playwright (6 passed), Tesseract OCR (2 passed), PDF extraction (1 passed), and dependency audit (0 vulnerabilities). The final evidence was captured from the hosted Linux workflow. Any later commits for this evidence record are documentation-only; executable source and test blobs are unchanged.


## AC-29 — Native macOS Catalog integration verification (2026-12-24)

Native macOS focused Catalog integration command at executable/test HEAD `bf261745f03a6afa4c44e81a775e92f552b4ae79`:

```sh
node --test \
  test/integration/catalog/catalog-backup-restore.test.js \
  test/integration/catalog/catalog-tutorial-reset.test.js \
  test/integration/catalog/system-cleanup.test.js
```

Result: 24/24 passed, 0 failed/cancelled/skipped/todo; 1,058.348458 ms. User's native macOS session reported macOS 27.2.1, Node.js v26.15.0 and npm 11.21.3. A separate native macOS trust/auditor batch at `b3cf716f536b8a40e004be962dc00f5154d704d0` passed 41/41 with no failures or skips. The later PR #801 commits through the current head changed only the two security documents, not source or tests. Native macOS evidence remains distinct from hosted Linux CI and mocked platform tests.


## AC-30 — New system creation destination assurance (2026-12-24)

The final `createSystem()` implementation inventories Books/ERP databases and SQLite sidecars, system/attachment directories and initially provisioned satellite targets before tenant writes; performs the complete mandatory DATA_DIR trust audit; refuses stale target paths; creates missing directory components beneath verified parents; reserves Books and ERP database files exclusively; and tracks operation-created paths so rollback removes only those paths. Initial satellite DB creation uses the same module-provisioning preflight and exclusive reservation path before SQLite opens the database.

The first CI attempt exposed a slug-generation gap: an unregistered stale Books DB was skipped in favour of a suffixed slug. The fix makes slug generation consult Catalog registrations only and delegates filesystem collisions to destination preflight. Regression tests now prove stale Books DB/WAL destinations preserve operator-owned bytes, and a forced late Books initialization failure removes the failed attempt's Books/ERP paths while preserving an operator-owned sentinel in a shared satellite directory.

Full hosted Linux CI [#51482436784](https://github.com/chrissherlock/entry/actions/runs/51482436784) passed on exact source/test commit `b56d8afa780406875db32aa556a602dbe8688937`: all eight jobs succeeded; four Node.js shards, 1,045 tests (1,038 passed, 0 failed, 7 skipped); Playwright 6/6; Tesseract OCR 2/2; PDF extraction 1/1; dependency audit 0 vulnerabilities. Both new regressions passed in shard 1. The current PR head differs from this tested source/test commit only by documentation; no source or test files changed after the successful run.


## AC-31 — Full-data clone destination assurance (2026-12-24)

Full-unmasked clone now builds a complete inventory of nested attachment source objects and target paths before writing any clone destination. It rejects symlinks and unsupported source object types; includes nested directories and files in collision preflight; creates target directories beneath verified parents; exclusively copies Books and attachment files and reserves ERP exclusively; and revalidates source directory/file objects immediately before target creation/copy. Rollback is limited to explicitly tracked clone-created paths and does not infer sidecar ownership from post-failure existence.

Regression tests cover root-audit failure, stale target preservation, de-identified and full-unmasked success, nested attachment copying, file/directory/nested symlink refusal, and a forced attachment-copy failure after clone storage creation. The rollback test injects a concurrent operator-owned Books WAL sidecar after preflight and confirms that it, a shared operator sentinel and the source system survive while clone-owned paths are removed.

Full hosted Linux CI [#51483237108](https://github.com/chrissherlock/entry/actions/runs/51483237108) passed on source/test commit `26ce54702a047cd257cb5d8a34321b775f4f27fe`: all eight jobs; 1,046 Node tests (1,039 passed, 0 failed, 7 skipped); Playwright 6/6; OCR 2/2; PDF 1/1; dependency audit 0 vulnerabilities.


## AC-34 — Direct satellite module provisioning assurance (2026-12-24)

Direct module provisioning audits the complete DATA_DIR before lazy Books/ERP context opening or module openers; validates existing Books, ERP, satellite DB and SQLite sidecar objects as regular non-symlink files; exclusively reserves missing ERP/satellite DBs; and creates missing directories beneath verified parents. Failure rollback is restricted to explicitly tracked DB reservations and directories. Sidecar ownership is not inferred from existence after preflight, preventing deletion of a concurrently created operator-owned sidecar.

Regression coverage verifies audit-before-open, missing Books refusal, partial-preflight rollback, exclusive missing satellite DB creation, repeat-provision preservation of existing business data, invalid Books/ERP/satellite/sidecar object rejection, and a forced module opener failure with a concurrent operator-owned WAL sidecar introduced after preflight. The sidecar and its non-empty parent survive while the attempt-owned DB reservation is removed.

Full hosted Linux CI [#51483870699](https://github.com/chrissherlock/entry/actions/runs/51483870699) passed on source/test commit `ad8502c9f7a18c4f31b9caccd7485edf2fa66941`: all eight jobs; 1,048 Node tests (1,041 passed, 0 failed, 7 skipped); Playwright 6/6; OCR 2/2; PDF 1/1; dependency audit 0 vulnerabilities.


## AC-34 — Direct satellite module provisioning verification (2026-12-24)

Direct provisioning audits DATA_DIR before lazy context/module openers, validates existing Books/ERP/satellite databases and sidecars as regular non-symlink files, exclusively reserves missing ERP/satellite DBs, and creates directories beneath verified parents. Failure rollback is restricted to explicitly tracked DB reservations and directories; sidecar ownership is not inferred from post-preflight existence.

Regression coverage includes audit-before-open, missing Books refusal, partial-preflight rollback, exclusive missing satellite DB creation, repeat-provision preservation of existing business data, invalid Books/ERP/satellite/sidecar object rejection, and a forced opener failure where an operator-owned WAL sidecar appears after preflight. The test proves the sidecar and its non-empty parent survive while the attempt-owned DB reservation is removed.

Full hosted Linux CI [#51483870699](https://github.com/chrissherlock/entry/actions/runs/51483870699) passed on source/test commit `ad8502c9f7a18c4f31b9caccd7485edf2fa66941`: all eight jobs; 1,048 Node tests (1,041 passed, 0 failed, 7 skipped); Playwright 6/6; OCR 2/2; PDF 1/1; dependency audit 0 vulnerabilities.


## Books first-run setup-token exclusive creation — #704 (2026-12-27)

Source review found that Books `writeFirstRunSetupTokenFile()` in `src/models/ledger/db.js` used overwrite-capable `fs.writeFileSync(path, ...)`, which could follow an existing symlink or truncate a pre-existing file. Catalog does not use this helper: its separate `writeNewCatalogFile()` already validates the parent and uses exclusive `fs.openSync(target, 'wx', 0o600)`; Catalog code is unchanged by #704.

The Books helper now opens the destination exclusively with `wx`, applies the private mode through the opened descriptor, writes through that descriptor, and on a write/close failure removes only the same regular-file inode created by that invocation. A pre-existing regular file, directory or symlink is left untouched. Regression coverage has been added for regular-file collision, symlink and dangling-symlink collision, directory collision, private mode and injected write failure/owned-file cleanup in `test/integration/books/first-run-setup.test.js`.

**Verification status:** PR #1007 merged to `main` as `e0c36de2b789f8419f3ad197c7e319baae435ac3`. Hosted CI [run #52113603872](https://github.com/chrissherlock/entry/actions/runs/52113603872) and Node.js profiling [run #52113603874](https://github.com/chrissherlock/entry/actions/runs/52113603874) passed on the final PR head. AC-01.1–AC-01.4 are verified; integrated parent acceptance remains pending required child #706 and #694 review.

## First-run setup-token publication recovery — #705 (2026-12-28)

Books `ensureAuthTables()` and Catalog `ensureDefaultCatalogAdmin()` now publish the exclusive private token file before committing `first_run_setup_token_hash`. If the file cannot be published, the hash write is not reached. If file publication succeeds but the database commit is interrupted, startup validates and adopts that same regular, non-symlink, private, current-user-owned file before committing the hash.

For the legacy hash-committed/file-missing state, both domains accept only an explicitly configured `ENTRY_SETUP_TOKEN` that verifies against the existing hash, then recreate the file exclusively. A missing or mismatched configured token, unsafe file, or file/hash mismatch fails closed; the stored hash is not rotated and existing filesystem entries are not overwritten. No raw token is emitted in diagnostics.

Regression cases have been added to `test/integration/books/first-run-setup.test.js` and `test/integration/catalog/first-run-setup.test.js` for pre-existing token-file adoption, matching-token republish after restart, mismatched-token refusal and publication failure followed by successful restart. The operator recovery matrix is documented in `TROUBLESHOOTING.md` and the operator-state manifest.

**Verification status:** PR #1008 merged to `main` as `c611273973f8c495e03dc88cd11d8bfa2d8b0466`. Hosted CI [run #52117995492](https://github.com/chrissherlock/entry/actions/runs/52117995492) and Node.js profiling [run #52117995506](https://github.com/chrissherlock/entry/actions/runs/52117995506) passed on the exact PR head. All four gates are verified and #705 was closed and accepted by #704 on 2026-12-28.

## Books first-run setup-token retirement — #706 (2026-12-28)

Books `completeFirstRunSetup()` currently commits the initial administrator and clears `first_run_setup_token_hash` in the same transaction, then calls `fs.rmSync()` for .first-run-setup-token and silently ignores every deletion error. The path is then discarded from the in-memory database handle. A permission or I/O failure can therefore leave the raw, invalidated token on disk without an operator warning or a durable retry marker.

The bounded correction retains the setup-token hash after the administrator transaction only while file retirement is pending. The token cannot authorize setup once an administrator exists. Books validates the reserved token path as a regular, non-symlink, service-owned private file, verifies its contents against the retained hash, and unlinks only the same file identity. The hash is cleared only after successful deletion or confirmed absence. A cleanup failure leaves the administrator committed, emits a warning with the path and error code but no raw token, and is retried during the next startup. If an older installation has a stale token file but its hash was already cleared by the previous implementation, startup warns and preserves it for operator review rather than deleting an entry whose identity cannot be proven. Catalog's separate guarded unlink behavior is unchanged.

Regression coverage is being added to `test/integration/books/first-run-setup.test.js` for permission and I/O failures, committed-admin preservation, restart retry, already-absent files, unsafe symlink and mismatched-content replacement preservation, and legacy hash-cleared stale files. Operator guidance and the security/test inventories are being reconciled.

**Verification status:** hosted CI [run #52121104662](https://github.com/chrissherlock/entry/actions/runs/52121104662) and Node.js profiling [run #52121104684](https://github.com/chrissherlock/entry/actions/runs/52121104684) passed on implementation/test head `c5d047e340611a5ad5059579d8fe6a71e41b19e1`. All four Node.js test shards and all nine CI jobs passed. The subsequent verification-status documentation reconciliation is non-functional and is rechecked by the final PR-head CI run; immediate-parent acceptance remains pending.

## AC-35 — Backup artifact and first-run token destination assurance (2026-12-24)

Promotion backups require a complete DATA_DIR trust audit and verified non-symlink parent; they refuse collisions and use exclusive `wx` creation with mode `0600`. Restore-overwrite includes the pre-restore Books DB backup in its target trust plan, rejects a collision before closing the target context, revalidates after close and copies the safety backup with `COPYFILE_EXCL`. Startup creates Catalog storage directories beneath the factory trust manifest. First-run setup-token creation uses audited exclusive owner-only creation; setup completion captures root/token identity and content digest and unlinks only the same regular token after revalidation.

Regression coverage proves promotion/restore backup sentinel preservation, successful backup paths, private promotion backup modes, first-run token collision refusal, mandatory-trust token creation with mode `0600`, and symlink replacement protection for token removal.

Full hosted Linux CI [#51484500035](https://github.com/chrissherlock/entry/actions/runs/51484500035) passed on source/test commit `07302f9a9e585650fc184e3ae109aff5f3555c36`: all eight jobs; 1,049 Node tests (1,042 passed, 0 failed, 7 skipped); Playwright 6/6; OCR 2/2; PDF 1/1; dependency audit 0 vulnerabilities.


## AC-24 / AC-25 — Linux and native macOS policy verification (2026-12-24)

**Linux:** `scripts/verify-linux-data-path-trust.mjs` blob `ce68ea9eef6d33b83a9a3c9d9722cd1cdcb9cdd4` and `test/scripts/verify-linux-data-path-trust.test.js` blob `3fba0d8faab77be463cf339e6191b5732170d6bf` cover ownership/mode, service-group membership, ACL output parsing (named/default grants, malformed/incomplete entries, missing inspector), and sticky-ancestor policy. Shared target/descendant tests cover nested traversal, missing/optional targets, symlinks/special objects, enumeration failures and bounds; child-process tests cover inherited umask `000`. Full hosted Ubuntu 24.04 CI [#51484500035](https://github.com/chrissherlock/entry/actions/runs/51484500035) passed all eight jobs: 1,049 Node tests (1,042 passed, 0 failed, 7 skipped), Playwright 6/6, OCR 2/2, PDF 1/1 and dependency audit 0 vulnerabilities. ACL parser tests use deterministic getfacl output fixtures; this run does not claim a separate setfacl-based mutation test of the host filesystem.

**Native macOS:** `scripts/verify-macos-data-path-trust.mjs` blob `8fba973651d7a4233a8be35b7a6f37bdf3eddbde` and `test/scripts/verify-macos-data-path-trust.test.js` blob `3177000b514d44d954156ea92ec37b8732f034b3` are identical at native tested SHA `1aa00f23bf96697dc9be9bee4673bc9c29adc4a0` and current PR source/test branch. Native tests install real ACL ACEs with `chmod +a` and verify directory mutation, regular-file write and inherited file-write denial, as well as POSIX ownership/mode, group membership, missing leaf, symlink and malformed ACL policy. User-run full `npm test` at `1aa00f23bf96697dc9be9bee4673bc9c29adc4a0` on macOS 27.2.1 / Node v26.15.0 / npm 11.21.3 passed: 1,038 tests, 1,007 passed, 0 failed, 31 skipped, 0 cancelled/todo; 13,229.05175 ms. The three Darwin-only native ACL ACE tests were part of that successful run. The later descendant-attestation regression was added after this native snapshot and is covered by Linux CI, not claimed as native macOS evidence.

### 2026-12-24 — Generation-bound Catalog provisioning verified

Catalog provisioning reservation work in #782 is merged through PR #792 at `0d9e5699c507e111265fcf21e5a59e0ec4cac73a`. Ordinary create, full/structure-only clone and restore-as-new acquire the complete path-generation manifest before filesystem mutation. System and ERP-module records bind to immutable generation and ERP/module identities; ordinary direct registration requires a validated reservation capability; lazy module creation checks generation-bound claims; and failed provisioning uses operation-scoped cleanup with release proof or `manual_repair` fencing. Canonical request fingerprints are HMAC-bound to idempotency records. Exact tested head `27fc946605ea51f0c3b5e84250d6c86d26336737` passed CI run [#51503226004](https://github.com/chrissherlock/entry/actions/runs/51503226004) (all eight jobs) and profiling run [#51503226099](https://github.com/chrissherlock/entry/actions/runs/51503226099).

The implementation does not provide cleanup/restore-overwrite exclusivity; that remains #783. Exhaustive process-kill injection at every filesystem mutation boundary is tracked separately in #805; #782 verifies the critical registration, post-satellite, lazy-module, restore-preflight, idempotency, concurrency and restart boundaries. No legacy path migration or production tenant filesystem mutation was performed. Existing same-UID/privileged-actor and general path-based TOCTOU limitations remain unchanged.

### 2026-12-25 — Catalog deletion-intent transaction implementation (#661)

The #661 branch replaces synchronous filesystem deletion in the ordinary deleteSystem() and resetTutorialSystems() request paths with a durable deletion-intent transaction. The operation is principal-scoped and idempotent; the canonical fingerprint binds operation kind and stable system/ERP/module/path-generation identities. Under one BEGIN IMMEDIATE transaction, the service revalidates actor and target eligibility, preflights all selected storage targets, transitions #660 path claims to cleanup_pending, retires operational registrations, tombstones #648 identities, and persists target-specific audit events plus PENDING #656 jobs, immutable path-free manifests and initial progress rows. Batch reset is atomic across all targets.

Physical file removal is deliberately not performed by the request. Context closure and listener notifications occur after commit; #656 owns the leased/fenced cleanup worker and its retry/manual-repair lifecycle. The #648 migration remains explicit and was not applied to a real Catalog. Deletion intent is fail-closed until the identity registry exists. Review and CI: https://github.com/chrissherlock/entry/pull/856.


## Cross-module financial integrity audit

[Issue #935 — Build a cross-module financial integrity and assurance matrix](https://github.com/chrissherlock/entry/issues/935) is the bounded audit workstream for financial invariants across ERP modules. It will map transaction/outbox integrity, tenant/book/entity/ledger ownership, monetary and quantity conservation, lifecycle/state-machine integrity, concurrency, failure recovery and the quality of supporting tests and evidence.

The matrix must distinguish three assurance classes for each invariant:

- **Preventive:** controls that prevent invalid state or effects from being committed.
- **Detective:** controls that identify existing or emerging inconsistency.
- **Recovery:** controls and procedures that safely reconcile or recover after interruption, duplicate delivery or uncertain outcomes.

This workstream is an audit and evidence map, not an implementation umbrella. It reuses existing ownership rather than duplicating it:

- [#129](https://github.com/chrissherlock/entry/issues/129) owns shared cross-module command/event/outbox contract conformance and its executable suite.
- [#130](https://github.com/chrissherlock/entry/issues/130) remains the production-readiness verification gate.
- [#924](https://github.com/chrissherlock/entry/issues/924) and [#927](https://github.com/chrissherlock/entry/issues/927) own focused Books journal/posting integrity work.
- [#933](https://github.com/chrissherlock/entry/issues/933) owns Investments FIFO concurrency integrity.
- [#934](https://github.com/chrissherlock/entry/issues/934) owns Payables supplier, PO, receipt and invoice ownership integrity.

The initial audit findings linked above are not evidence that all modules or workflows have been audited. Unknown, partially verified and untested controls must remain explicitly identified until supported by source inspection and execution evidence.

## Cross-module financial integrity audit — 2026-12-26 update

The bounded audit workstream is tracked in [#935 — Build a cross-module financial integrity and assurance matrix](https://github.com/chrissherlock/entry/issues/935), under parent #796. Its evidence matrix is maintained at [cross-module-financial-integrity-matrix.md](https://github.com/chrissherlock/entry/blob/main/devdocs/security/cross-module-financial-integrity-matrix.md).

**Progress:** AC-01 through AC-07 are VERIFIED as source/test mapping and issue-reconciliation gates (7/7, 100%). This is completion of the audit deliverable, not implementation or certification of the identified controls. These gate statuses mean the source/test/control map is complete to the documented scope; they do not certify that all controls are implemented or effective.

The audit reviewed all 12 financial modules and shared accounting/ledger/identity/outbox boundaries. It records preventive, detective and recovery controls separately, including explicit evidence limitations. The suite-level CI evidence is [run #51926024250](https://github.com/chrissherlock/entry/actions/runs/51926024250), successful on source commit `c9b0582`; subsequent audit commits were documentation-only.

### New focused findings under #796

- [#936 — Enforce controlled Tax period transitions and locked-period integrity](https://github.com/chrissherlock/entry/issues/936) owns the Tax period status graph, locked-period write protection and audited exceptional correction/reopening.
- [#937 — Prevent Payables invoices from reusing the same receipt evidence](https://github.com/chrissherlock/entry/issues/937) owns durable receipt-to-invoice allocation, three-way-match no-reuse/concurrency and recovery. It depends on #934 and is separate from #934's supplier/PO/receipt ownership and #229's payment settlement.

### Existing implementation owners updated with audit evidence

- [#129](https://github.com/chrissherlock/entry/issues/129): shared outbox/command conformance, Stock core inventory cross-database posting, detective control-balance populations and adapter test gaps.
- [#133](https://github.com/chrissherlock/entry/issues/133): concrete object-level book/entity/ledger scoping candidates across satellite modules.
- [#141](https://github.com/chrissherlock/entry/issues/141): Stock core inventory/Books transaction separation and warehouse transfer race.
- [#229](https://github.com/chrissherlock/entry/issues/229): Payables control-balance endpoint population and true AP settlement reconciliation.
- [#230](https://github.com/chrissherlock/entry/issues/230): Leasing contract transition graph and duplicate reversal race.

Other existing owners remain in place: #126, #131, #134, #135, #180–#183, #228, #231–#233, #247, #248, #613, #615, #617, #924, #927, #933 and #934. The matrix records the exact boundaries and reasons no duplicate issues were created.

### Assurance limitations

No targeted direct-SQL bypass, cross-book attack, two-connection race, process-kill, uncertain-commit or cross-database partial-commit reproduction was executed by this audit. These remain explicitly unverified and are assigned to the focused implementation/test issues or the remaining AC-07 reconciliation. The successful general CI run is not evidence that these missing adversarial scenarios have been tested.


**Audit completion update — 2026-12-26:** [#935](https://github.com/chrissherlock/entry/issues/935) is complete as an audit deliverable (7/7 gates). The final prioritised register is in [cross-module-financial-integrity-matrix.md](https://github.com/chrissherlock/entry/blob/main/devdocs/security/cross-module-financial-integrity-matrix.md), section 14. New focused children #936 and #937 are linked from parent #796. Existing implementation owners have been updated with evidence. All implementation issues remain open until their own acceptance criteria and verification gates are completed.

## #643 — Single-database tenant identity authority and explicit bootstrap — 26 December 2026

The #643 implementation stream now includes the single-database local identity path. Catalog/multi-database authority is unchanged: Catalog systems.erp_guid remains canonical and the separate ERP metadata record remains a verified mirror. In single-database mode, the immutable local installation GUID is persisted in erp_metadata in the same SQLite database used by Books.

Merged in [PR #938](https://github.com/chrissherlock/entry/pull/938) as `ac27e4bbc10f2a16e21ae5d5c5fe3bf7645fae4a`:

- Schema-only setup creates the singleton identity table, singleton bootstrap-audit table and immutable guards; it never inserts the identity row.
- Authenticated single-database requests resolve the persisted UUIDv4 and construct the frozen typed principal envelope from the authenticated human or integration record.
- Missing identity, malformed schema, missing guards, ambiguous rows or identity/audit mismatch fail closed. No normal startup generation, replacement or repair is permitted.
- The explicit identity:bootstrap-local command requires an existing eligible Books database, explicit operator/reason/confirmation, generates the GUID internally and commits the identity and audit rows atomically. It refuses known Catalog-managed Books paths and repeat bootstrap.
- The operator procedure is documented in docs/operations/tenant-bound-principal-context-runbook.md.

Focused coverage is test/integration/books/local-erp-identity.test.js, included in npm run test:erp-identity. It covers schema-only startup, missing-row denial, local human principal binding, caller-supplied X-ERP-Id rejection, immutable rows, audit mismatch, atomic rollback, CLI confirmation, repeat refusal and Catalog-managed path refusal.

**Verification status:** AC-02.6–AC-02.8 are VERIFIED and merged. Exact-head required CI [#51930944839](https://github.com/chrissherlock/entry/actions/runs/51930944839) and full-suite profiling [#51930944835](https://github.com/chrissherlock/entry/actions/runs/51930944835) passed. All tests use disposable databases; no live database bootstrap or tenant mutation was performed. The documented CLI remains an explicit operator action and is not part of normal startup.


### Common typed identity envelope across operating modes — #643 AC-04.1

Catalog multi-database and single-database authentication expose the same trusted envelope schema: `tenantErpGuid`, `principalType` and `principalId`. The tenant GUID source is deliberately mode-specific (Catalog `systems.erp_guid` plus verified ERP metadata mirror, or validated local `erp_metadata.erp_guid`); the principal source is deliberately principal-specific (authenticated tenant-local `users.id` for human sessions, or enabled tenant-local `integrations.id` for managed integration bearers). API credential IDs and caller-supplied identity metadata are not principal identifiers. The Catalog and local Books HTTP integration suites exercise both supported principal paths; the local suite asserts the same envelope shape and exact signed-claim equality. Generic service tokens remain untyped and outside this supported envelope.

### Tenant-bound shared identity receiver enforcement — #643 AC-04.2

The active shared-token receiving boundary identified by the #643 source inventory is Leasing (`apps/leasing/app.js`), mounted by `src/app.js` at `/leasing` and the legacy `/leases` alias. The receiver requires an independently resolved tenant GUID before constructing an actor from a verified token. Catalog mode re-resolves the system and verifies its ERP metadata mirror; single-database mode resolves the persisted local identity. Missing resolver/identity fails closed; signed tenant mismatch is rejected before actor construction. AC-04.2 was verified and merged in [PR #941](https://github.com/chrissherlock/entry/pull/941), exact-head CI [#51935647606](https://github.com/chrissherlock/entry/actions/runs/51935647606) passed. Pre-attached actor bypass is a separate AC-04.3 control and is also verified, not outstanding.

### Receiver-side pre-attached actor rejection — #643 AC-04.3

The Leasing receiver does not trust a pre-attached req.user or caller-created req.identityContext. It reruns configured upstream authentication, requires a factory-created trusted envelope, verifies actor/principal type and ID equality, and compares the envelope tenant with the independently resolved receiver tenant. Tests cover absent, forged, partial, frozen-but-untrusted, stale-tenant and conflicting-principal state plus valid trusted human/integration envelopes and the mounted host-authenticated route. AC-04.3 was verified and merged in [PR #944](https://github.com/chrissherlock/entry/pull/944); exact-head CI [#51938906925](https://github.com/chrissherlock/entry/actions/runs/51938906925) and profiling [#51938906896](https://github.com/chrissherlock/entry/actions/runs/51938906896) passed.

### Clone/restore-as-new source identity and credential isolation — #643 AC-04.4

Clone-as-new and restore-as-new allocate fresh ERP/module identities; a signed source-tenant erp2 context token is rejected by the target Leasing receiver because its independently resolved tenant GUID differs. The cross-module AC-04.4 regression covers both actual new-tenant target GUIDs and a positive same-tenant recovery control that preserves the exact ERP/module identity map and path-generation ID. Existing #645 clone/restore tests prove source Books sessions and service bearer tokens do not transfer, copied accounts/password hashes are disabled/discarded, integrations/webhooks are disabled and secrets cleared, and same-tenant recovery retains only target identity authority. Permanent tombstones remain terminal: overwrite/reactivation is rejected; recovery requires restore-as-new with fresh identities. AC-04.4 was verified and merged in [PR #945](https://github.com/chrissherlock/entry/pull/945); exact-head CI [#51939660195](https://github.com/chrissherlock/entry/actions/runs/51939660195) and profiling [#51939660121](https://github.com/chrissherlock/entry/actions/runs/51939660121) passed. All evidence is from disposable fixtures; no live clone, restore or overwrite was performed.
### #643 AC-05 regression, principal-class and documentation status

- **AC-05.1:** Negative erp2 verifier/receiver matrix and legacy-token rejection are verified in [PR #946](https://github.com/chrissherlock/entry/pull/946); exact-head CI [#51940719484](https://github.com/chrissherlock/entry/actions/runs/51940719484) and profiling [#51940719447](https://github.com/chrissherlock/entry/actions/runs/51940719447) passed.
- **AC-05.2:** Caller actor spoofing, real signed cross-tenant replay, descriptive activeSystemSlug stability and integration credential rotation exact-envelope assertions are verified in [PR #949](https://github.com/chrissherlock/entry/pull/949); exact-head CI [#51942632358](https://github.com/chrissherlock/entry/actions/runs/51942632358) and profiling [#51942632372](https://github.com/chrissherlock/entry/actions/runs/51942632372) passed. The test does not rename Catalog systems.slug.
- **AC-05.3:** Human and managed-integration principals are the only supported typed envelope classes. Generic service tokens are denied typed-token issuance/Core membership pending #639; Catalog Admin remains a separate authority plane. The explicit four-class matrix is merged in [PR #950](https://github.com/chrissherlock/entry/pull/950); exact-head CI [#51943194982](https://github.com/chrissherlock/entry/actions/runs/51943194982) passed. This was documentation-only; the unchanged test/code head passed profiling [#51942632372](https://github.com/chrissherlock/entry/actions/runs/51942632372).
- **AC-05.4:** Reconciliation of the five canonical security/operations/testing documents is in progress. The operator runbook documents only the implemented local bootstrap command, completed token cutover, supported principal classes, safe diagnostics and verified Catalog clone/restore boundaries.
- **AC-05.5:** Final exact-head focused/full-suite verification and evidence handoff to #638 remain outstanding. No production bootstrap, identity repair or live tenant mutation is authorised by #643.


## Service-account principal and credential boundary — #639

The design contract is recorded in [service-account-principal-contract.md](service-account-principal-contract.md). It separates the durable tenant-scoped `service_account` actor from its one-or-more API credentials, keeps integration principals distinct, requires explicit exact-book Core membership and least-privilege capabilities, and prohibits implicit authority from ledger access, broad roles, creator metadata or token scopes.

**Status is design-only.** Existing generic service tokens remain denied at the Core boundary. The #643 shared-token receiver controls are verified for human and integration principals only; current receivers do not accept `service_account`. A separately scoped implementation must add trusted service-account resolution/status checks at every relevant receiver and prove credential/principal revocation, tenant binding, membership isolation and audit behaviour before enablement. No schema, credential, membership or production data change is authorised by #639.


## Trusted Core membership provisioning — #957

The internal `createCoreMembershipProvisioner()` boundary is implemented in `src/models/core/membership-provisioning.js`. It requires a branded frozen request identity, an independently resolved book tenant, an independently resolved active target principal, and a host-verified book-creation context for the first OWNER. Subsequent requests require a current exact-book ACTIVE OWNER/ADMIN and create only non-authorising PENDING rows. Capability flags are derived from a server-owned policy version; caller-supplied flags are ignored. Service accounts and privileged OWNER/ADMIN/APPROVER/TREASURER requests remain denied.

Membership, idempotency and append-only audit writes share one SQLite transaction. Duplicate request keys with changed payloads fail; unique exact-subject constraints prevent duplicate live requests; there is no in-place update API. Target acceptance, independent approval, activation and later lifecycle transitions remain explicitly unimplemented and must be delivered separately. Focused regression coverage is in `test/integration/core/core-membership-provisioning.test.js`; this internal primitive does not add an HTTP administration route or alter production membership data.

## Core book-membership governance — #641

The membership lifecycle and authority contract is recorded in [core-book-membership-governance-contract.md](core-book-membership-governance-contract.md). It defines exact-book grants to canonical typed principals, server-derived role capabilities, invitation/acceptance, maker-checker, owner succession, immediate revocation, profile-mode boundaries, append-only audit and transactional rollback on audit failure.

**Source-audit findings:** the current membership table has free-form actor IDs and mutable capability/active flags without effective dates or approval/revocation history; `upsertMembership()` updates rows in place without appending audit; there is no dedicated membership administration route; the governance-context endpoint currently accepts maker_actor_id from request data; and PERSONAL_BOOK governance currently returns authorised without checking membership. These findings require separately scoped implementation. #640 owns legacy actor reconciliation, #638/#639 own principal identity, and #635 owns route-level exact-book enforcement. No schema or production membership change is authorised by #641.

**AC-02 design detail:** the membership subject is (exact Core book ID, canonical tenant GUID, supported principal type, stable tenant-local principal ID). The book tenant and principal tenant are independently resolved; mismatch, unsupported type, unknown/disabled/ambiguous principal and unresolved legacy actor all deny. Membership lifecycle is versioned and auditable: pending requests never authorise, activation requires exact-target acceptance plus all required approvals, suspension/revocation deny on the next authorization decision, and revoked/expired grants are terminal. Invitation acceptance is single-use and bound to the target tuple, exact book, role/policy version and request version; service-account invitations are handled by the accountable human owner/issuer, never by the service-account actor. The #956 alpha schema migration and #957 bounded internal pending-grant writer implement only the storage/provisioning primitives. Invitation acceptance, independent approval, activation, revocation, governed lifecycle transitions and route enforcement remain separate implementation work.


## Wave 2 Security & Financial Integrity Remediation Summary — 2026-12-28

The following Wave 2 security, auditability, and cross-module financial-integrity controls were implemented, verified on `main` (macOS local test runs + `npm run lint` + `npm run lint:ai-directives`), and closed:

| Issue | Control / Domain | Key Files | Verified Commit | Test Evidence |
|---|---|---|---|---|
| #919 | Fail-closed shared-identity role parsing & Leasing receiver authorization | `packages/shared-identity/index.js`, `apps/leasing/app.js` | `c315b06d` | `test/unit/security/wave2-security-hardening.test.js` (5/5 passed) |
| #924 | SQLite same-ledger account ownership & no-delete posted journal triggers | `src/models/ledger/db.js` | `c315b06d` | `test/unit/security/wave2-security-hardening.test.js` (5/5 passed) |
| #933 | Transactional FIFO tax-lot selection & conditional consumption in Investments | `apps/investments/service.js` | `c315b06d` | `test/unit/security/wave2-security-hardening.test.js` (5/5 passed) |
| #934 | Composite supplier/book/PO/receipt ownership enforcement in Payables | `apps/payables/db.js`, `apps/payables/service.js` | `c315b06d` | `test/unit/security/wave2-security-hardening.test.js` (5/5 passed) |
| #936 | Forward-only Tax period transitions (`OPEN -> REVIEW -> LODGED -> LOCKED`), lock triggers & audited `reopenTaxPeriod()` | `apps/tax/db.js`, `apps/tax/service.js` | `c315b06d`, `6936c265` | `wave2-security-hardening.test.js` (5/5) + `employee-vehicle-tax-assessments.test.js` (2/2) |
| #937 | Durable `payables_invoice_receipt_allocations` preventing receipt-evidence reuse | `apps/payables/db.js`, `apps/payables/service.js` | `c315b06d` | `test/unit/security/wave2-security-hardening.test.js` (5/5 passed) |
| #744 (+ 25 children) | Webhook destination and outbound egress | [#1122](https://github.com/chrissherlock/entry/issues/1122) | Resolved: validated URL, public IPv4/IPv6 DNS policy, pinned transport, redirect refusal and host allowlist implemented and tested |
| Catalog audit-chain hardening, v2 event-ID hashing, pre-router audit context, offline break-glass recovery | `src/models/catalog/audit-events.js`, `src/models/catalog/catalog.js`, `src/controllers/catalog.js`, `src/app.js`, `scripts/recover-catalog-admin.js` | `8eab9b43` | 7/7 + 13/13 Catalog audit & clone security suites passed |
| #667 | Tutorial-reset request-level audit coverage | `src/app.js`, `src/controllers/catalog.js` | `6d6e9558` | 10/10 tutorial-reset HTTP audit tests passed |
| #178 | Fail-closed external-support trace redactor (`?profile=external-support`) | `src/models/diagnostics/external-support-redactor.js`, `src/app.js` | `3d0de62e` | 22/22 external-support trace redaction tests passed |
| #928 | Reusable server-side maker-checker segregation-of-duties primitive | `packages/shared-runtime/maker-checker.js` | `6a6c798a` | Unit/integration verification on `main` |
| #158 | RFC 6238 TOTP MFA with backup codes & encrypted secret handling | `src/models/auth/totp-mfa.js` | `303e94fb` | 2/2 TOTP MFA tests passed |
| #714 | Catalog audit-log archiver & retention verifier | `src/models/catalog/audit-archiver.js` | `303e94fb` | 1/1 audit-archiver test passed |

### Residual Risks & Ongoing Programme Governance
- All 7 direct children of #796 (`#919`, `#924`, `#933`, `#934`, `#935`, `#936`, `#937`) are closed and accepted.
- Broader deployment/production-readiness release verification (`#130`) and Wave 3/4 single-module hardening remain explicitly tracked in their own issues rather than absorbed into #796.
- Future security findings continue to follow the `AGENTS.md` rule requiring concurrent updates to this document and the relevant subsystem security specification.


- **2026-12-29 — Outbound webhook destination security:** Source review of `src/models/integrations/outbox.js` found HTTP(S)-prefix-only subscription validation and delivery to the persisted target URL without an explicit host/IP, DNS rebinding, redirect or network-egress policy in the inspected path. Created [#1122](https://github.com/chrissherlock/entry/issues/1122) under #1104 after open/closed duplicate search. Updated the webhook specification and cross-module security inventory. No tests or runtime security exercises were run; implementation is blocked pending architecture approval.

- **2027-01-02 — Outbound webhook destination hardening:** Implemented #1122 destination policy in `src/models/integrations/webhook-destination-policy.js` and enforced it at subscription creation and every dispatch attempt in `src/models/integrations/outbox.js`. Added tests for IPv4/IPv6 ranges, DNS rebinding, redirects, host allowlists and local-development exceptions.
