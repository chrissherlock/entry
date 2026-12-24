# Entry application code-audit specification

> **Status:** Engineering audit standard — initial version  
> **Created:** 2026-12-23  
> **Applies to:** The complete Entry repository: application code, shared platform, all ERP modules, APIs, persistence, integrations, user interfaces, tooling, deployment, tests and documentation.  
> **Related guidance:** [Entry testing methodology](../testing/test-methodology.md), [test-suite architecture](../testing/test-architecture.md), [Developer Quality & Diagnostics Handbook](../developer-quality-and-diagnostics.md), [Contributing to Entry](../../CONTRIBUTING.md), and [AGENTS.md](../../AGENTS.md).  
> **Audit report index:** [devdocs/audits](README.md)

This specification defines a repeatable method for conducting a comprehensive code audit of Entry. It is intended to be used for future audits by a developer, reviewer or AI coding agent. It describes how to establish scope, inspect the repository, follow behaviour across layers, assess evidence, record findings, manage issue-driven remediation and produce a durable report.

The specification is deliberately broader than a security review or a code-quality checklist. Entry is an accounting system and an expanding ERP platform. A meaningful audit must examine correctness, financial integrity, authorization, tenant isolation, reliability, lifecycle, usability, accessibility, operability, compatibility and maintainability, including the interactions between them.

This document defines the **audit method**. It does not assert that every part of Entry has already been audited, that every desirable tool is installed, or that any particular finding exists. Confirm repository state and tool availability at the start of each audit.

---

## 1. Audit objectives

An Entry audit should establish, with traceable evidence:

1. Whether implemented behaviour agrees with the product requirements, architectural decisions, published contracts and documented operational model.
2. Whether business and accounting invariants are enforced at the authoritative boundary, not merely assumed by the UI or caller.
3. Whether authentication, authorization, tenant boundaries, duties and segregation of duties are consistently enforced.
4. Whether data is valid, correctly scoped, durable, recoverable and protected throughout its lifecycle.
5. Whether synchronous and asynchronous workflows behave correctly under retries, duplicates, concurrency, partial failure, restart and recovery.
6. Whether modules and shared services interact through explicit, versioned and appropriately owned contracts.
7. Whether tests provide convincing evidence for the behaviour and failure modes that matter.
8. Whether operators and users can understand, diagnose and safely operate the system.
9. Whether the codebase can be built, installed, upgraded, supported and maintained reproducibly on its declared platforms.
10. Whether documentation, tests, architecture and implementation describe the same system.

An audit is not a search for the largest possible number of issues. The goal is to discover material defects and risks, distinguish confirmed defects from questions or improvements, avoid duplicate reports, and leave an evidence trail that supports correction and verification.

### 1.1 Audit principles

- **Evidence before assertion.** Every finding must be supported by source, tests, configuration, runtime evidence or a reproducible reasoning chain.
- **Behaviour before file count.** Follow an operation through its actual call path and enforcement boundaries. Reviewing many files is not proof of coverage.
- **Invariants before implementation details.** Establish what must always be true, then inspect where and how it is enforced.
- **Authoritative boundary.** Validate rules at the service, persistence, API or external boundary that owns them. UI restrictions and mocks alone are insufficient.
- **Defence in depth.** Different enforcement layers may need separate evidence; do not treat similar tests as duplicates without comparing what they prove.
- **Failure paths matter.** Review denial, rollback, retry, timeout, crash, concurrency, restart and cleanup paths, not only successful requests.
- **Data minimisation.** Logs, traces, audit events, exports, fixtures and diagnostic artifacts must not become secondary disclosure channels.
- **Explicit ownership.** Every resource, state transition, database, event and integration needs a clear owner and lifecycle.
- **No false certainty.** Mark assumptions, inaccessible evidence, unverified hypotheses and unreviewed areas explicitly.
- **No silent scope drift.** A related concern may be noted, but keep it in scope only if it materially affects the audit objective; otherwise create a clearly labelled follow-up or separate audit.
- **No speculative fixes.** During a discovery-only audit, inspect and report. Do not change application code or tests unless implementation is explicitly requested.
- **Durable reporting.** The report must allow another engineer to understand what was reviewed, what was found, why it matters, and what remains.

---

## 2. Audit types and planning

One audit can combine several types, but identify the principal type and its boundaries.

| Audit type | Main question | Typical evidence |
|---|---|---|
| Whole-application audit | Are the application's major capabilities and cross-cutting concerns sound together? | Architecture map, module-by-module review, cross-cutting paths, risk register |
| Domain/module audit | Does a particular module meet its business, security, data and lifecycle contract? | Domain invariants, service/API/database paths, module tests |
| Cross-cutting audit | Is a shared concern enforced consistently across modules? | Call-site inventory, shared middleware/services, consumer matrix |
| Security/privacy audit | Can an actor, tenant, process or data path exceed intended trust boundaries? | Threat model, authorization paths, negative tests, secret/data-flow review |
| Accounting/data-integrity audit | Are financial state, postings, balances and history correct and durable? | Independent reconciliation, journal and subledger evidence, database invariants |
| Architecture/dependency audit | Are ownership, dependency direction, contracts and lifecycle coherent? | Import/dependency graph, registry, ADRs, package boundaries |
| Operational/readiness audit | Can the application be installed, upgraded, backed up, restored and diagnosed safely? | Installer/service scripts, deployment docs, migrations, CI and recovery tests |
| UX/accessibility audit | Can intended users complete tasks safely and understand the system? | Browser journeys, accessible semantics, keyboard/focus behaviour, workflow review |
| Change/PR audit | Does a specific change correctly and safely implement its stated purpose? | Exact diff, affected callers, tests, CI, migration and compatibility evidence |

### 2.1 Define the audit charter before inspecting code

Record:

- audit title, purpose, type and requested outcome;
- repository and exact branch, tag or commit SHA;
- date, reviewer(s), and review environment;
- included modules, packages, workflows, platforms and data paths;
- excluded areas and why;
- relevant issues, PRs, plans, ADRs, specifications and prior audit reports;
- expected depth: inventory, targeted review, full path review, test execution, runtime assessment or independent verification;
- batch size and reporting cadence;
- whether the work is discovery-only or includes remediation;
- known constraints, unavailable services, missing credentials or inaccessible environments.

A branch name alone is not a sufficient audit identity: branches move. Record the commit SHA. If the branch advances during review, either pin the review to the original SHA or explicitly record which batches were reviewed at which commits.

### 2.2 Establish authoritative references

Before judging implementation, identify the applicable sources of truth:

1. Accepted ADRs and approved architecture specifications.
2. Normative product/domain requirements and published API/event contracts.
3. Database schema, migrations and persistence constraints.
4. Module registry, capability/permission catalogues and ownership declarations.
5. Operational and deployment contracts.
6. Tests and test inventory/invariant matrix.
7. Current implementation.

Do not assume documentation is correct merely because it is documentation, or code is correct merely because it is implemented. Record contradictions. An obsolete ADR, ambiguous requirement or missing policy decision may be the actual finding.

For each important rule, identify its authority and the production enforcement point. If there is no agreed rule, classify the gap as a **design/policy decision required**, not a confirmed implementation defect.

---

## 3. Repository and system reconnaissance

Start with a reproducible inventory. Do not immediately read files in alphabetical order or begin filing issues after isolated observations.

### 3.1 Establish repository state

Record and verify:

- repository identity and remote;
- current branch and HEAD SHA;
- working-tree status and uncommitted changes, if local access is available;
- base branch and merge base for PR audits;
- package manager, lockfiles, runtime pin and package scripts;
- CI workflows and required checks;
- relevant tags/releases and supported runtime/platform declarations.

For a PR audit, inspect the exact PR diff **and** surrounding source, callers, tests, contracts and migrations. A diff-only review misses integration defects; a full repository review without change focus can miss regressions introduced by the PR.

Do not stage, commit, push, merge, force-push or delete branches unless explicitly authorised. Do not imply that local commands were run if they were not. Distinguish GitHub connector/source inspection from commands executed in a developer's local environment.

### 3.2 Build a repository map

Inventory at least:

- executable entry points and application bootstrap;
- HTTP routes, controllers, middleware and serializers;
- domain models, services, policies and repositories;
- shared packages and cross-cutting infrastructure;
- module registry and dynamic loading/discovery;
- database schemas, migrations, seeds and compatibility adapters;
- event producers, outbox/inbox, workers, scheduled jobs and consumers;
- external APIs, webhooks, file formats and third-party integrations;
- frontend applications, shared components, state management and browser assets;
- CLI, installer, startup/shutdown, service manager and deployment scripts;
- configuration, secrets, feature flags and runtime capability checks;
- tests, fixtures, mocks, architecture checks and CI workflows;
- ADRs, developer docs, user guides and operator procedures.

Use the actual repository tree and registries to establish the inventory. Do not assume that a module list in an old document is complete. Record the source of the inventory and any dynamically discovered modules or plugins.

### 3.3 Map execution and data flows

For high-risk operations, draw a simple flow from entry to durable outcome. Typical paths include:

- browser → HTTP route → middleware → controller → domain service → database;
- authenticated actor → capability resolution → module grant → duty/SoD evaluation → persistence;
- source module → outbox → dispatcher → destination API → inbox/idempotency → Books posting;
- user upload → parser/OCR → validation → domain record → attachment storage;
- scheduled job → execution context → worker → state transition → notification;
- installer → runtime/configuration checks → dependency install → migration → service startup;
- backup → snapshot → off-host copy → restore → validation/reconciliation.

Identify trust boundaries, transaction boundaries, asynchronous hand-offs, resource ownership and failure points. A sequence diagram is useful when the order or responsibility is ambiguous.

---

## 4. Application-wide audit coverage model

The following coverage matrix is the minimum planning checklist for a whole-application audit. It is not a claim that every item applies to every module. Mark each item **reviewed**, **not applicable with reason**, **not reviewed**, or **blocked**. Do not silently omit a category.

### 4.1 Shared platform and application shell

Review:

- application construction, dependency injection and lifecycle;
- module registry, module discovery, capability declarations and ownership;
- shared configuration and precedence across launch paths;
- request IDs, tracing, structured logging, diagnostics and error handling;
- authentication, session management, authorization and permission graph;
- tenant/system/ledger context resolution and isolation;
- shared database abstractions, migrations, transactions and connection lifecycle;
- shared event, outbox, inbox, scheduler and worker infrastructure;
- shared file/storage, attachment, export and import infrastructure;
- common UI shell, navigation, status, error and loading states;
- graceful shutdown, resource disposal, health/readiness and startup recovery.

### 4.2 Domain modules

At the time of writing, Entry's documented ERP module set includes Books, Leases, Loans, Stock, Payroll, Treasury, Payables, Receivables, Tax, Assets, Projects and Investments. Confirm the live module registry and include every registered module, including new modules introduced after this document.

For **each** module, review the same core dimensions:

1. Domain purpose, ownership and supported workflows.
2. Authoritative data model, schema and migration history.
3. Domain invariants and validation rules.
4. Service methods and transaction boundaries.
5. API routes, input validation, authorization and serialization.
6. User interface workflows, roles, errors and accessibility.
7. Cross-module dependencies, event contracts and data ownership.
8. Accounting or operational effects, reconciliation and audit trail.
9. Idempotency, concurrency, retry and failure recovery.
10. Reporting, exports, imports and data retention.
11. Tests, fixtures, coverage gaps and test ownership.
12. Documentation, operator controls and supportability.

Module-specific risks must be added rather than hidden by the common template. Examples include payroll privacy and statutory calculations; stock quantity/cost/valuation; tax period and jurisdiction rules; leases/loans amortisation and interest; treasury cash movement and reconciliation; payables/receivables approval, settlement and subledger tie-out; assets depreciation/disposal; investments valuation; projects cost allocation; and Books journal/control-account integrity. These examples are prompts, not substitutes for each module's actual requirements.

### 4.3 Cross-cutting concerns

Review each concern across all affected modules and layers, not only in the shared helper.

| Concern | Questions to answer |
|---|---|
| Identity and authentication | Are principals established by trusted server-side mechanisms? Are passwords, sessions, tokens, API keys and recovery flows safe? |
| Authorization and SoD | Are roles, duties, module grants, object ownership and separation-of-duties constraints enforced on every path, including background work and direct APIs? |
| Tenant/system/ledger isolation | Can identifiers, caches, files, jobs, queries or tokens cross tenant, system or ledger boundaries? |
| Accounting correctness | Are journals balanced, amounts exact, control accounts protected, subledgers reconciled and reversals traceable? |
| Data integrity | Are constraints, foreign keys, unique keys, state machines and referential rules enforced in persistence as well as application code? |
| Transactions and atomicity | What is committed together? What external side effects can escape rollback? How are partial outcomes recovered? |
| Idempotency and replay | Are retries, duplicate requests, duplicate events and replay safe and bounded? |
| Concurrency and locking | Are competing writers, workers and schedulers coordinated without lost updates, double posting or deadlock? |
| Outbox/inbox and events | Are events durable, versioned, authenticated, ordered where required, retried and deduplicated? |
| Audit and trace | Are business audit, security audit and diagnostic traces kept distinct, complete enough, redacted and independently verifiable? |
| Secrets and privacy | Are secrets protected at rest/in transit and absent from logs, traces, audit details, exports, screenshots and fixtures? |
| Input/output handling | Are validation, canonicalisation, encoding, escaping, file parsing and output serialization safe? |
| Filesystem and storage | Are paths contained, symlinks/races handled, permissions appropriate, and temporary artifacts tracked and cleaned? |
| Imports/exports | Are format/version, size limits, validation, partial failures, privacy and data loss addressed? |
| Backup/restore and migration | Are snapshots consistent, WAL included, upgrades restart-safe, backups verified, and restore tested? |
| Performance and scale | Are queries indexed, loops bounded, streams backpressure-aware, memory use controlled and resource limits explicit? |
| Resilience and availability | What happens on dependency outage, timeout, disk full, process crash, queue saturation or partial shutdown? |
| Configuration and feature flags | Are values validated, defaults safe, precedence explicit and invalid modes fail closed? |
| Compatibility | Are runtime, OS, architecture, database, browser, package and API/event versions declared and tested? |
| Accessibility and usability | Are workflows understandable, keyboard operable, semantically labelled and safe under errors? |
| Observability | Can operators correlate and diagnose failures without exposing sensitive data or mistaking traces for authoritative records? |
| Documentation and governance | Do docs match code, have owners and lifecycle metadata, and describe actual operational responsibility? |


### 4.4 Audit dimensions

Security is an important audit dimension, but it is not the definition or boundary of an audit. Unless the audit charter explicitly limits the work to a security review, assess the selected system or module across all applicable dimensions below. A finding may span more than one dimension; record its primary impact and relevant secondary dimensions rather than forcing it into a single category.

| Dimension | Questions to answer |
|---|---|
| Security | Are trust boundaries, authentication, authorisation, tenant isolation, tamper resistance and abuse controls effective? |
| Completeness | Are all material operations and state transitions represented, including failures, denials, rollbacks, lifecycle events and asynchronous outcomes? |
| Integrity | Are records and relationships internally consistent, tampering detectable, ordering/identity sound, and corruption/recovery semantics explicit? |
| Accuracy | Do records faithfully describe who did what, when, to which target, with what outcome and reason? |
| Consistency | Do transactions, retries, migrations, imports, exports, backups, restores and clones preserve the intended semantics? |
| Privacy | Are personal, tenant, financial and credential data minimised, correctly scoped, retained and disclosed only where justified? |
| Availability and resilience | Can failures, outages, resource exhaustion, crashes or partial completion silently lose evidence or prevent safe operation? |
| Performance and scalability | Are query, verification, migration, streaming and retention costs bounded and appropriate as data grows? |
| Usability | Can intended users find, interpret, filter, export and act on information without misleading presentation or workflow traps? |
| Accessibility | Are interfaces semantically structured, keyboard operable, perceivable and compatible with assistive technology? |
| Operations and compliance | Are retention, archival, monitoring, backup, restoration, incident response and operator responsibilities defined and workable? |
| Maintainability | Are schemas, contracts, implementation, tests and documentation understandable, extensible and consistently maintained? |

For a focused subsystem audit, apply these dimensions to the subsystem's actual responsibilities and boundaries. Mark dimensions **reviewed**, **not applicable with reason**, **not reviewed**, or **blocked** in the coverage record. Do not treat “no issue found” as proof of exhaustive coverage. A security-only audit may legitimately narrow its scope, but its title, charter and conclusions must say so.


### 4.4 Tooling, build and operations

Include developer and operator tools in the audit scope:

- package scripts, lockfiles, dependency installation and dependency security;
- CI workflows, test sharding, caches, artifacts and required branch protections;
- code generation, schema generation, linting, formatting and static checks;
- migration and release tools;
- installer, update/rollback tooling and service scripts;
- diagnostic scripts, profiling, benchmark and test-isolation tooling;
- developer container/dev environment and platform-specific dependencies;
- backup/restore, retention and archival procedures;
- docs governance and link validation.

Check both the tool itself and its effect on production. A CI check that silently skips files, a migration tool that is not restart-safe, or a diagnostic script that deletes outside its own temporary directory can be a material product risk.

---

## 5. Standard review method

Use this sequence for each selected audit area. It is intended to be repeatable across batches and reviewers.

### Step 1 — State the expected behaviour

Write a short claim in observable terms. Identify the actor, state, operation, expected result and invariants.

Examples:

- “A user with only the inventory-read capability cannot read tenant financial data.”
- “A retried outbox delivery creates at most one journal.”
- “A failed migration leaves the original database recoverable and startup does not mistake partial state for completion.”
- “A de-identified clone contains no source credentials or direct user identifiers.”

If the expected behaviour cannot be stated because the policy is ambiguous, record the question and find the owner/ADR rather than inventing a rule.

### Step 2 — Identify the authoritative owner and enforcement points

Find:

- domain owner and module;
- route/controller and middleware, if applicable;
- service/policy that owns the rule;
- persistence constraint or transaction boundary;
- downstream consumer or external authority;
- tests that prove each boundary.

Do not stop at a UI check or helper implementation if the route, worker or database can bypass it.

### Step 3 — Trace all relevant call paths

Search for:

- the function and all callers;
- route registrations and middleware ordering;
- direct database writes and alternate entry points;
- background jobs, CLI and scheduled invocations;
- tests, mocks, fixtures and seed paths;
- configuration toggles and compatibility branches.

Build a caller/callee inventory where a shared helper is used widely. For cross-cutting concerns, identify both compliant and exceptional call sites. A single correct middleware does not prove every route uses it.

### Step 4 — Inspect state and data contracts

Review:

- schema and migrations;
- types, nullability, defaults, uniqueness, foreign keys and CHECK constraints;
- input validation and canonical representation;
- serialization and backward/forward compatibility;
- ownership and retention;
- transaction composition and external side effects;
- event/audit/trace payloads;
- backup and recovery representation.

For a financial workflow, independently calculate the expected financial result and inspect persisted journals, source documents, subledger and control-account balances. Do not accept an HTTP success response as proof of accounting correctness.

### Step 5 — Examine the complete lifecycle

For each important resource or operation, review applicable states:

- creation and initialisation;
- read/list/search/export;
- update and state transition;
- disable/revoke/archive/delete;
- expiry and scheduled cleanup;
- migration and version upgrade;
- backup, restore and clone;
- retry, replay and duplicate;
- crash, timeout, partial completion and restart;
- retention and eventual removal.

Consider whether the lifecycle is complete: can a resource become orphaned, inaccessible, silently skipped or impossible to recover?

### Step 6 — Challenge the happy path

At minimum, consider applicable cases from this set:

- valid success;
- malformed, missing, oversized or boundary input;
- unauthenticated, wrong role, wrong duty and wrong tenant;
- disabled, expired, revoked or stale identity;
- duplicate, replayed or concurrent request;
- conflict, stale version or already-transitioned state;
- failure before transaction commit;
- failure after commit but before response;
- failure between database and filesystem/service side effects;
- timeout, disconnect, queue saturation or dependency outage;
- restart during operation and recovery afterwards;
- cleanup failure and resource leak;
- corrupted, legacy or unknown-version data;
- export/diagnostic redaction and privacy leakage.

Do not mechanically demand every case for every function. Record why a materially relevant case is not applicable.

### Step 7 — Evaluate test evidence

Use the repository's [Entry testing methodology](../testing/test-methodology.md) and [test-suite architecture](../testing/test-architecture.md). Select the narrowest test boundary that proves the invariant, adding higher-level tests where composition creates additional risk.

Ask:

- Would the test fail if the defect were reintroduced?
- Does it assert durable state, not merely a return value?
- Is expected output calculated independently of the implementation?
- Does it exercise the actual enforcement point?
- Does it cover negative and failure cases?
- Does it test real database semantics where relevant?
- Are mocks clearly scoped to what they can prove?
- Is fixture isolation and cleanup failure-safe?
- Is concurrency deterministic rather than sleep-based?
- Is there equivalent evidence elsewhere, and is that evidence genuinely as strong?

A missing test is not automatically a separate issue if the underlying defect already includes the required test. Avoid creating one issue for the defect and another duplicate issue merely saying “add tests”.

### Step 8 — Compare implementation with architecture and documentation

Check that code, ADRs, user docs, operator guides, API contracts and tests agree. Note:
- stale or contradictory claims;
- undocumented operational responsibility;
- implicit assumptions;
- unsupported compatibility promises;
- architectural exceptions that have become de facto design;
- security or financial controls documented but not enforced.

A documentation-only discrepancy can still be a valid finding when it causes unsafe operation or incorrect expectations.

### Step 9 — Form and classify a finding

Use the evidence standard and severity model in sections 7 and 8. Search existing issues before creating a new one. If the evidence is incomplete, record it as an open question or follow-up review area, not a confirmed defect.

### Step 10 — Record the review area even when no issue is found

The audit report must account for all planned areas. Use:
- **Finding:** one or more issues raised;
- **Existing issue:** gap already tracked; link it and explain whether current code still exhibits it;
- **No new finding:** reviewed; no additional defect established;
- **Not applicable:** explain why;
- **Blocked/inconclusive:** state what evidence is missing and what is needed next.

“No new finding” is not the same as “proven defect-free”.

---

## 6. Domain-specific audit guidance

### 6.1 Accounting and financial workflows

For every material financial workflow, identify the source document, event, subledger, outbox, Books journal and reconciliation/reporting path as applicable.

Check:

- debit/credit equality and journal immutability;
- exact currency minor units, decimal precision and rounding point/mode;
- FX direction, rate provenance, date and conversion precision;
- tax code/rate/date provenance and jurisdiction;
- account ownership, control-account restrictions and posting-rule resolution;
- subledger-to-GL reconciliation for the same ledger and as-of date;
- idempotency and duplicate delivery;
- reversals, adjustments and correction history;
- period locks, close state and backdated entries;
- approval, maker/checker and SoD boundaries;
- pending, rejected, failed and partially settled states;
- reporting/aging and historical reconstruction.

Expected results must be independently derived. Where possible, use a hand-calculated example or a separate reconciliation query rather than a helper shared with production code.

### 6.2 Security, identity and privacy

Use a threat-oriented review. Identify assets, actors, trust boundaries, entry points and attacker-controlled values. Consider:

- anonymous users, ordinary users, administrators, module owners and break-glass operators;
- tenant users attempting cross-tenant access;
- one module attempting to exceed its declared authority in another;
- compromised/expired/revoked tokens and sessions;
- self-approval, privilege escalation and duty switching;
- forged actor/context headers or request-body identity;
- path traversal, symlinks, race conditions and unsafe file upload;
- injection, XSS, CSRF, SSRF and unsafe deserialisation where applicable;
- brute-force, rate-limit bypass and resource-exhaustion paths;
- secret leakage through logs, audit, traces, exports, errors and test artifacts;
- personal and financial data copied to clones, backups, packages or diagnostics.

Review both positive and negative paths. Confirm server-side enforcement and persistence of denials where the security contract requires an audit record. A frontend-hidden button is not an authorization control.

### 6.3 Database, migration and recovery

For each database or persistent store, record owner, path, schema version, journal mode, backup mechanism, migration sequence and lifecycle.

Inspect:
- schema constraints and indexes;
- transaction boundaries and isolation/locking;
- WAL and snapshot consistency;
- migration ordering and idempotency;
- partial migration markers and restart behaviour;
- backup creation before mutation;
- source preservation and no-overwrite behaviour;
- sidecar and temporary artifact tracking;
- resource closure on success and failure;
- multi-database/filesystem atomicity boundaries;
- restore validation and post-restore reconciliation.

Inject failures at meaningful boundaries where a test seam exists. Do not introduce production-only failpoints or unsafe runtime switches merely to test failure. If reusable fault injection is missing and needed, create a separate engineering issue.

### 6.4 Events, audit trails, outbox and tracing

Keep these concepts distinct:

- **Business records** are authoritative domain state.
- **Accounting journals** are authoritative financial postings.
- **Security/business audit events** record who did what, when and with what outcome under an explicit integrity/retention contract.
- **Operational traces/logs** help diagnose execution and may be bounded or best-effort.

Review event identity, schema/versioning, canonical serialization, hash/integrity semantics, actor and tenant attribution, append atomicity, ordering, redaction, retention, export, verification and access control.

For outbox/inbox workflows, inspect durable intent, idempotency key, delivery attempts, retry/backoff, terminal state, duplicate consumer behaviour, replay and reconciliation. Trace events are not proof that a transaction committed. A local hash chain is not protection against an operator who can rewrite the database and recompute the chain.

### 6.5 Frontend, UX and accessibility

Review real workflows, not only isolated components:

- navigation, task discovery and domain context;
- loading, empty, partial, stale and error states;
- form validation, confirmation and destructive actions;
- clear status of saved, pending, rejected and failed operations;
- permissions reflected accurately without treating UI as enforcement;
- keyboard-only operation, visible focus and focus restoration;
- semantic headings, labels, roles, names and live status announcements;
- contrast, zoom/reflow and responsive layouts;
- accessible tables, dialogs, menus and in-place detail panels;
- prevention of accidental duplicate submissions;
- privacy of displayed/exported information.

Use Playwright or manual browser review where rendering and interaction are the risk. Automated accessibility checks are useful but do not prove full accessibility. Record browser, viewport, user role and workflow tested.

### 6.6 Integrations and external dependencies

For each integration, record:

- producer/consumer and authoritative owner;
- authentication and trust model;
- schema/version/contract;
- timeouts, retry and idempotency;
- rate limits and backpressure;
- partial failure and reconciliation;
- secret/configuration handling;
- test doubles versus real integration evidence;
- operational diagnostics and failure ownership.

A mock can prove local logic, not remote service acceptance. State explicitly whether a test used a stub, simulator, sandbox or real service.

### 6.7 Tooling, build, deployment and support

Audit tools as production-critical software where they can affect deployment or data.

Review:
- reproducible dependency installation and lockfile use;
- minimum/supported/tested runtime versions;
- OS and architecture declarations;
- installer checks and safe failure;
- service-manager launch parity and configuration precedence;
- immutable release directories and mutable operator state;
- transactional upgrade, rollback and restart;
- health/readiness semantics;
- logs, diagnostics, support bundles and sensitive data;
- backup/restore and operator runbooks;
- CI path filters, matrix coverage, required checks and artifact retention.

Distinguish **minimum required**, **supported**, **tested**, and **recommended** versions/platforms. Do not infer support from the fact that code happens to run on a platform.

---

## 7. Evidence and confidence standard

Every finding must have enough evidence for another engineer to reproduce or independently verify the reasoning.

### 7.1 Minimum evidence for a confirmed finding

Record:

1. Exact branch and commit SHA.
2. File path and exact symbol/function/route/schema/line range where useful.
3. Relevant callers or middleware ordering.
4. Expected contract/invariant and its authoritative source.
5. Actual implementation behaviour.
6. A concrete failure scenario or impact chain.
7. Existing test coverage and the specific gap.
8. Related issues/PRs/ADRs checked for duplication or conflict.
9. Recommended correction and acceptance criteria.

A source line by itself is not evidence of impact. Explain the sequence that makes it a defect.

### 7.2 Confidence labels

| Confidence | Meaning | Reporting treatment |
|---|---|---|
| Confirmed | Source/runtime/test evidence demonstrates the gap and impact follows from the code path. | Create or update an issue. |
| Strongly indicated | Evidence points to a likely defect, but one important path or condition is not verified. | Record as provisional and state the missing verification; avoid overstating. |
| Hypothesis / question | Policy or behaviour is unclear, or the claim is not yet substantiated. | Record as an open question or request a policy decision, not a bug claim. |
| Not reproduced | A suspected issue was tested/reviewed but not demonstrated. | Record evidence and conditions; do not claim it is fixed or impossible. |
| No new finding | The selected scope was reviewed and no additional concrete defect was established. | Keep the area in the report. |

### 7.3 Evidence hierarchy

Use the strongest evidence available:

1. Reproducible runtime behaviour with controlled inputs and observable durable state.
2. Focused regression test demonstrating the failure.
3. Exact source and complete call path showing the failure condition.
4. Database schema/constraint or migration evidence.
5. CI/test output from the exact audited or fixing commit.
6. Authoritative ADR/spec/contract and operational documentation.
7. Inference from partial code, naming or stale docs.

Lower-ranked evidence can identify where to investigate, but should not be presented as stronger than it is. Cite source paths and commit SHAs in the report. Link issues, PRs and CI runs.

### 7.4 Distinguish fact, inference and recommendation

Use explicit language:

- **Observed:** directly visible in code/output.
- **Demonstrated:** reproduced or tested.
- **Impact:** consequence that follows under stated conditions.
- **Potential impact:** consequence requiring an unverified condition.
- **Recommendation:** proposed remediation, not existing behaviour.

Avoid phrases such as “secure”, “atomic”, “immutable”, “fully audited”, “tested” or “supported” unless the exact property and boundary are established.

---

## 8. Finding severity and prioritisation

Use a consistent severity model. Severity reflects the plausible impact and exploitability in the real Entry context, not how easy the fix is or how many lines are involved.

| Severity | Definition | Examples |
|---|---|---|
| **Critical** | Immediate risk of systemic financial corruption, broad unauthorized access, catastrophic data loss or compromise of the core trust boundary. | Cross-tenant access to all financial data; unauthenticated arbitrary posting; unrecoverable destruction of authoritative ledgers. |
| **High** | Serious financial, security, privacy or availability impact with a credible path under normal or reasonably likely conditions. | Unauthorized approval/payment, duplicate journals, credential reuse across environments, migration that can destroy source data. |
| **Medium** | Material but constrained correctness, control, privacy, resilience or operational risk; workaround or limiting condition exists. | Audit evidence omission, incorrect status classification, recovery gap with bounded scope, significant privacy leakage to privileged operators. |
| **Low** | Limited impact, defence-in-depth gap, minor usability/documentation problem or narrow maintainability issue. | Incomplete diagnostics, non-critical validation edge case, stale instructions with a safe alternative. |
| **Informational / enhancement** | No defect against the current documented contract; optional improvement or policy choice. | Automated immutable off-host archival where operator-managed export is the current contract. |

For each finding, also record:

- likelihood/triggering conditions;
- affected roles, tenants, modules and data;
- whether exploitation requires privileged access;
- data integrity/confidentiality/availability impact;
- detectability and recovery;
- existing controls and workarounds;
- confidence and severity rationale.

Do not inflate severity merely because an issue contains the word “security”. Do not downgrade a financial-integrity defect because it is hard to exploit. Keep priority separate from severity if the repository uses labels or milestone planning.

---

## 9. Issue management and remediation workflow

### 9.1 Search before creating

Before opening an issue:

1. Search open and closed issues using exact symbols, paths, behaviour and synonyms.
2. Inspect candidate issue bodies, comments, acceptance criteria and closure reason.
3. Check related PRs and commits where possible.
4. Decide whether the candidate is the same defect, a subcase, a new manifestation, a policy question or a separate enhancement.
5. If existing issue covers it, add evidence/update the existing issue rather than creating a duplicate.
6. If the earlier issue is closed, determine whether the current code still exhibits the behaviour and whether closure explicitly accepted it. Do not assume “closed” means “fixed”.

A broad umbrella issue may not cover a concrete newly discovered path. Explain the distinction before creating a child or separate issue.

### 9.2 Issue structure

A well-formed defect issue should include:

- concise, behaviour-focused title;
- severity and applicable labels;
- summary and current observed behaviour;
- expected behaviour/contract;
- exact source paths and symbols;
- reproduction steps or concrete triggering sequence;
- impact and affected boundaries;
- root cause, where established;
- acceptance criteria with observable outcomes;
- required regression tests and relevant test layers;
- dependencies and parent/child relationship;
- audit report path and batch number.

Do not put credentials, personal data or production records in issue bodies. Use synthetic values and redacted examples.

For policy/design questions, label them clearly as decisions required and avoid describing an unmade decision as a confirmed defect. For optional enhancements, state the current contract and why the proposal goes beyond it.

### 9.3 Parent/child and audit linkage

Where a parent issue represents the audit programme or a larger workstream:

- create child issues only for independently actionable findings;
- explicitly link child and parent in both bodies when native relationship metadata is unavailable;
- keep the parent audit log concise but sufficient to navigate;
- maintain the detailed area-by-area record in the Markdown report;
- do not create an issue for every reviewed area or every missing test.

The report is the audit record; GitHub issues are the work queue and acceptance contract. Neither replaces the other.

### 9.4 Discovery versus remediation

Keep the stages distinct:

**Discovery**
1. Review a batch.
2. Record all areas and findings.
3. Search/create issues.
4. Update the audit report and parent log.
5. Stop at the agreed batch boundary.

**Remediation**
1. Select an issue and confirm its current acceptance criteria.
2. Reinspect the current source and all relevant callers.
3. Design the smallest coherent correction.
4. Add regression tests before or with the fix.
5. Consider adjacent states, failure paths and compatibility.
6. Implement on the authorised branch.
7. Run focused tests, neighbouring suites and relevant broader checks.
8. Inspect CI on the exact commit.
9. Review the diff and update docs/contracts.
10. Link fixing PR/commit and evidence in the issue and audit report.
11. Close only when acceptance criteria are met.

If implementation reveals a distinct defect, create a follow-up issue and continue recursively only when the user has asked for that workflow. Do not silently expand a discovery-only audit into implementation.

### 9.5 Fix tracking

The audit report must include, for each finding:

- issue ID and URL;
- current issue state at report update;
- fixing PR URL, when one exists;
- relevant commit SHA(s);
- test commands and actual local outcomes;
- CI run URLs and conclusion for the exact commit;
- review status and residual risk;
- closure date or accepted deferral rationale.

A PR that merely contains the audited branch is not a fixing PR. Do not list a commit as a fix unless its diff implements the finding. A green CI run from an earlier commit does not validate a later commit.

---

## 10. Audit batching and coverage control

Large audits should be divided into manageable, explicit batches. Batch size is a reporting/attention control, not a measure of audit completeness.

### 10.1 Build a review register first

Create a numbered list of review areas from the repository map and coverage matrix. Each area should have:
- unique audit ID;
- scope and expected behaviour;
- source paths/symbols;
- dependencies/related areas;
- planned test evidence;
- review status;
- resulting issue IDs.

Avoid arbitrary file counts. One area may cross several files; one file may contain several distinct areas. Split areas where the risk or ownership differs.

### 10.2 Batch rules

- Agree the number of areas per batch with the user.
- Review only the next unreviewed areas unless a dependency requires revisiting an earlier one.
- Do not count a partially inspected area as complete.
- Do not repeat a previous area merely to fill the batch.
- If a new finding reveals a missed dependency, add that dependency to the register and explain the scope change.
- If fewer areas remain than the requested batch size, review the remainder and say that the register is exhausted.
- Stop after the requested batch and report; do not continue unprompted.
- Record the exact branch/commit if it changes between batches.
- Update the same dated report after each batch. Preserve earlier batch entries.

### 10.3 Coverage status

Use a consistent status vocabulary:

- **Not started**
- **In progress**
- **Reviewed — no new finding**
- **Reviewed — existing issue**
- **Reviewed — new issue**
- **Blocked**
- **Not applicable**
- **Re-review required**

An audit can be called complete only when the agreed scope register is accounted for, blocked areas are disclosed, critical dependencies are resolved or accepted, and the final report states the limitations. Never infer whole-module or whole-application completion from a fixed number of batches.

---

## 11. Tests, tools and evidence collection

Use existing repository tools first. Tool availability changes; inspect the current package scripts, workflows, docs and installed toolchain before relying on a command.

### 11.1 Baseline inspection tools

Common tools and approaches include:

- Git status, log, diff, blame and branch/commit inspection;
- repository tree and file inventory;
- ripgrep/search for symbols, callers, route registration and configuration keys;
- dependency/import graph inspection;
- package scripts and lockfile review;
- schema/migration inventory and SQL inspection;
- static analysis, linting and formatting checks already configured;
- test suite inventory and invariant matrix;
- CI workflow and artifact inspection;
- ADR, API contract and docs-governance checks.

Use targeted searches and follow the actual call graph. Search results are a navigation aid, not proof that all relevant paths have been found.

### 11.2 Test and runtime evidence

Use the established test layers:

- unit and policy tests;
- service/component tests;
- database integration tests;
- HTTP/API integration tests;
- cross-module integration tests;
- contract tests;
- browser/end-to-end and accessibility checks;
- architecture/governance tests;
- migration/legacy and backup/restore tests.

Use actual database engines for transaction/locking/migration claims. Use real external services where the acceptance claim requires remote acceptance; otherwise label the test as stubbed/simulated. Use independent calculations for accounting results.

### 11.3 Static analysis and security tools

Inspect the repository's actual tool configuration before running or recommending tools. Possible classes include:

- dependency/advisory scanning;
- secret scanning;
- static application security testing;
- dependency/license inventory;
- SQL/schema and migration checks;
- path/taint/data-flow analysis;
- accessibility scanners;
- API schema/contract validation;
- performance profiling and query-plan analysis.

Do not claim a tool is installed or has scanned the repository unless its configuration and actual execution are verified. A clean scanner report does not prove the absence of a vulnerability; explain its coverage and exclusions.

### 11.4 Runtime and production evidence

Where authorised and safe, use:
- application logs and structured diagnostics;
- request/trace correlation;
- database snapshots and read-only inspection;
- metrics, profiling and query plans;
- browser Network/Console and Playwright traces;
- controlled fault injection;
- backup/restore drills and migration rehearsal.

Never point destructive tests at production or shared operator data. Do not access production secrets or customer records without explicit authority and an approved handling process.

### 11.5 Record exact verification

For every executed command or CI run, record:
- command/workflow name;
- runtime/tool version where material;
- branch and exact commit SHA;
- environment assumptions;
- pass/fail/skip result;
- relevant output or artifact link;
- known exclusions.

Use precise statements:
- “Focused unit test passed locally at commit X.”
- “CI run Y passed at commit X.”
- “Not run.”
- “Unable to run because dependency/service Z was unavailable.”

Never infer success from an absent error message or an incomplete workflow.

---

## 12. Report format and repository conventions

All audit reports belong under `devdocs/audits/`.

### 12.1 Directory and filename

Use a date-stamped directory:

```text
devdocs/
  audits/
    README.md
    audit-methodology-and-specification.md
    YYYY-MM-DD/
      <scope>-audit-report.md
```

Use the date the audit report was initiated, not a date chosen later to imply a new audit. If the same audit continues across days, keep updating the original report and record each batch's actual date. A distinct audit with a distinct charter gets its own dated directory.

### 12.2 Required report sections

Every report should contain:

1. Title, date, status, repository, branch and exact audited SHA(s).
2. Audit parent issue and related PRs, clearly distinguishing provenance from fixes.
3. Executive summary and scope.
4. Method and source/test/doc inventory.
5. Limitations, exclusions and blocked areas.
6. Coverage register with every reviewed area and status.
7. Batch-by-batch review log.
8. Detailed findings with evidence, impact, confidence and severity.
9. Existing issues checked and duplicate rationale.
10. Issue-to-fix tracking table (PRs, commits, tests, CI and state).
11. Accepted risks, policy questions and optional enhancements.
12. Remaining work and next checkpoint.

A report may be concise for a narrow audit, but it must not omit the coverage register or evidence needed to understand its conclusions.

### 12.3 Report maintenance

- Append new batches; do not overwrite previous findings.
- Correct mistakes transparently with a dated correction note.
- If issue state changes, update the report and retain enough history to understand the transition.
- When an issue is split, superseded or closed as duplicate/not planned, link the successor or explain the disposition.
- Keep remediation tracking current, but treat GitHub as authoritative for live issue/PR state.
- Link all issues, PRs, commits, CI runs, ADRs and source files where stable URLs are available.
- Never include secrets, real customer data, raw personal information or unsafe diagnostic bundles.

---

## 13. Audit completion and sign-off

An audit is complete only when:

- the charter's scope has a coverage status for every planned area;
- all important cross-cutting paths have been traced across their actual consumers;
- all confirmed findings have issue records or an explicitly documented reason for not creating one;
- policy questions, blocked areas and limitations are visible;
- duplicates and existing issues have been checked;
- evidence and severity are stated without overclaiming;
- report and parent issue logs are updated;
- any remediation undertaken has exact PR/commit/test/CI evidence;
- unresolved risks and residual uncertainty are summarised.

A report should conclude with one of:

- **Complete within stated scope** — every planned area accounted for; limitations listed.
- **Partially complete** — remaining areas or blocked evidence identified.
- **Discovery complete; remediation outstanding** — findings recorded, not yet fixed.
- **Re-review required** — source changed materially, fix changed the threat surface, or new evidence invalidated earlier conclusions.

Do not use “fully audited”, “secure”, “compliant” or “defect-free” as an unqualified conclusion.

### 13.1 Independent review

For high-severity findings or broad architectural conclusions, seek a second reviewer where practical. Ask the reviewer to challenge:
- the expected contract;
- the claimed reproduction/impact;
- whether the issue is already covered;
- severity and exploitability;
- proposed acceptance criteria;
- whether the test would catch recurrence.

An independent reviewer should inspect the evidence, not merely approve the wording.

---

## 14. Practical audit checklist

Use this condensed checklist at the start and end of an audit. The detailed guidance above governs when the checklist is insufficient.

### Before review

- [ ] Charter, type, scope and exclusions recorded.
- [ ] Exact repository, branch and commit recorded.
- [ ] Existing reports, issues, PRs, ADRs and specifications checked.
- [ ] Module/package/runtime/test/CI inventory established.
- [ ] Coverage register and batch plan created.
- [ ] Discovery-only versus remediation scope agreed.

### For each review area

- [ ] Expected behaviour and invariant stated.
- [ ] Domain owner and authoritative enforcement point identified.
- [ ] Callers, routes, workers and alternate entry points inspected.
- [ ] Persistence, transactions and external side effects inspected.
- [ ] Lifecycle, failure, retry, concurrency and recovery considered.
- [ ] Security, privacy, tenant and audit implications considered.
- [ ] Existing tests evaluated for failure sensitivity.
- [ ] ADR/docs/contracts compared with implementation.
- [ ] Existing issues searched before creating a new one.
- [ ] Area status and evidence recorded even when no issue is raised.

### Before closing a batch

- [ ] Every planned area in the batch has a status.
- [ ] New findings have evidence, impact and acceptance criteria.
- [ ] Duplicates and related issues have been checked.
- [ ] Parent issue log updated where applicable.
- [ ] Dated Markdown report appended.
- [ ] Source/test changes and test execution accurately disclosed.
- [ ] Batch summary and remaining scope reported; then stop.

### Before closing an audit

- [ ] Entire agreed scope register accounted for.
- [ ] Blocked/not-applicable areas justified.
- [ ] Cross-cutting consumers checked, not just shared helper.
- [ ] Findings linked to issue records.
- [ ] Fix PRs/commits/CI evidence verified at exact SHAs.
- [ ] Residual risks and accepted policy decisions documented.
- [ ] Completion status uses the precise language in section 13.

---

## 15. Relationship to other engineering standards

This audit specification complements rather than replaces existing Entry standards:

- [Entry testing methodology](../testing/test-methodology.md) defines how tests are selected and what evidence they prove.
- [Entry test-suite architecture](../testing/test-architecture.md) defines test layers, ownership and repository layout.
- [Developer Quality & Diagnostics Handbook](../developer-quality-and-diagnostics.md) defines diagnostic capabilities and investigation practices.
- [Contributing guide](../../CONTRIBUTING.md) defines contribution and engineering conventions.
- [ADRs](../../docs/adr/) define accepted architectural decisions and their rationale.
- [Audit reports](README.md) preserve date-stamped evidence of actual reviews.

If this specification conflicts with a more specific accepted ADR, security contract, accounting invariant or normative test methodology, do not silently override it. Identify the conflict, determine which source is authoritative, and record a required clarification or update.

---

## 16. Change history

| Date | Change |
|---|---|
| 2026-12-23 | Initial whole-application audit specification created alongside the dated audit-report area. |
