# Entry Specification Estate Audit Method

| Metadata | Details |
|---|---|
| Document role | Audit method and reviewer rubric. This document is not a product or module specification. |
| Status | Proposed for review |
| Owner | Entry architecture and engineering governance |
| Applies to | The repository-wide specification and design-document inventory tracked by issue [#1432](https://github.com/chrissherlock/entry/issues/1432) |
| Governing standard | [Specification Authority and Conformance Standard](specification-authority-standard.md) |
| Subject-specific standard | [Module Specification Standard](module-specification-standard.md) |
| Baseline | `main` at `b2aea848b3662793c02395f1c115ec2dc0a8059e` |
| Audit issue | [#1432](https://github.com/chrissherlock/entry/issues/1432) |

## 1. Purpose

Use this method to identify and assess every repository artefact that defines, constrains, explains, records or claims Entry product or engineering behaviour.

The audit must establish:
- what each document is and what authority it claims
- which requirements, domains, modules or technical contracts it governs
- whether its content is complete and internally consistent for its declared role
- whether it conflicts with another artefact or duplicates an existing authority
- what evidence supports its claims
- what must change, who owns the change and which existing issue already tracks it

The audit must not infer product requirements from current implementation. Code, tests, routes, schemas and screens are implementation evidence. They do not silently amend normative requirements.

## 2. Governing principles

1. **Requirements lead implementation.** Assess normative documents against the required target behaviour, not the current code.
2. **Authority is explicit.** A document's title, folder or use of the word "specification" does not by itself establish its authority.
3. **One concern, one authoritative home.** Companion documents may add detail, but they must state their relationship to the governing specification.
4. **Conformance is separate.** Implementation status belongs in a conformance register or audit, not inside normative requirements.
5. **Scope is approved, not inferred.** Existing code or a competitor's feature list does not establish Entry product scope.
6. **Evidence is reproducible.** Every finding identifies a path, section, baseline commit and supporting/conflicting source.
7. **No silent resolution.** Conflicts, missing decisions and uncertain applicability remain visible until an authorised decision resolves them.
8. **No duplicate work.** Search existing issues, ADRs and PRs before recommending new work.
9. **Type-specific depth.** Apply only relevant criteria to each document type. Do not penalise an ADR for lacking a module workflow catalogue, or a conformance register for not being a normative specification.
10. **No cosmetic pass.** Headings, diagrams, document length, a CI presence check or a passing test do not prove substantive completeness.

## 3. Inventory inclusion rules

### 3.1 Include

Include a repository file when it materially does one or more of the following:
- states a product capability, boundary, edition, jurisdiction or roadmap commitment
- defines a domain concept, business rule, lifecycle, calculation or accounting treatment
- defines module ownership, responsibilities, dependencies or cross-module behaviour
- defines architecture, security, identity, authorisation, audit or data governance
- defines an API, event, schema, persistence or integration contract
- defines a workflow, user journey, navigation model, UX/UI behaviour or accessibility requirement
- records a binding architectural decision or approved constraint
- maps an external obligation to Entry behaviour or claims conformance
- records implementation status or evidence against requirements
- establishes a standard, policy, authoring rule or verification obligation governing the above

Include files outside `docs/` when their content meets these rules, including root governance files, `.agent/`, `devdocs/`, `tutorials/`, `examples/` and machine-readable registries or schemas.

### 3.2 Exclude, but record the exclusion rule

Do not include ordinary source code, generated build output, test fixtures, release notes, one-off scratch notes or user tutorials as normative specifications solely because they mention product behaviour. Include them only when they make an authoritative or relied-upon contract claim.

Do not inventory every test file individually. Inventory test architecture, test strategy, verification matrices and conformance evidence registers. Link detailed test inventories as evidence where relevant.

Do not inventory third-party vendor files, dependency documentation or generated API output as Entry-owned normative artefacts. Record them as external evidence or generated outputs when relevant.

### 3.3 Candidate versus confirmed item

A path or filename match creates an **inventory candidate**, not an automatic normative specification. Assess content and record the final disposition:
- IN SCOPE — normative specification
- IN SCOPE — ADR / binding decision
- IN SCOPE — architecture or technical contract
- IN SCOPE — workflow or UX/UI contract
- IN SCOPE — standard / governance policy
- IN SCOPE — conformance / implementation evidence
- IN SCOPE — roadmap / delivery plan (non-normative)
- COMPANION — supporting guide or explanatory reference
- EXCLUDED — no material specification or contract content
- SUPERSEDED — replaced by an identified current authority
- DUPLICATE — duplicate content with an identified canonical home

A candidate must not disappear from the inventory without a recorded disposition and rationale.

## 4. Document taxonomy

Assign one primary type and any useful secondary tags.

| Type | Purpose | Primary audit focus |
|---|---|---|
| Product / capability | Defines product outcomes, capability boundaries, editions and intended users | Approved scope, actor/outcome, lifecycle, exclusions, provenance |
| Domain / business | Defines business concepts, rules, calculations and lifecycle | Definitions, ownership, invariants, conditions, examples, exceptions |
| Module | Defines a module's complete target contract | Module standard, ownership, capabilities, rules, data, accounting, interfaces, security, UX obligations, verification |
| Cross-cutting platform | Defines shared services and guarantees | Authoritative ownership, consumers, trust boundaries, common failure semantics |
| Architecture | Defines target structure, components and integration | Context, responsibilities, boundaries, quality attributes, failure and evolution |
| ADR | Records a material decision and rationale | Context, decision, alternatives, consequences, status, scope, supersession |
| API / data / event | Defines machine-to-machine or persistence contracts | Schema, semantics, validation, identity, versioning, lifecycle, errors, idempotency |
| Security / control | Defines identity, authorisation, SoD, privacy, audit and threat controls | Principal/actor, enforcement point, delegation, denial, revocation, provenance, abuse cases |
| Workflow / process | Defines end-to-end business execution | Trigger, roles, preconditions, handoffs, decisions, outputs, exceptions, recovery |
| UX / UI / accessibility | Defines user-facing structure and interaction | Workflow origin, capability authority, states, accessibility, responsive behaviour |
| External obligation / crosswalk | Maps law, standards or external requirements to Entry | Authoritative source, version/effective date, applicability, requirement and evidence |
| Conformance / implementation audit | Records what the current implementation satisfies | Requirement link, status, baseline, exact evidence, gaps and issue ownership |
| Roadmap / delivery plan | Sequences intended work | Authority disclaimer, scope, dependencies, status, links to normative requirements |
| Standard / governance | Defines how other artefacts are authored, reviewed or verified | Authority, applicability, testability, precedence, ownership and change control |
| Companion guide | Explains use or implementation without owning requirements | Clear non-normative role, links to authoritative sources, no conflicting claims |

## 5. Required inventory fields

Each candidate record must contain:

| Field | Requirement |
|---|---|
| Repository path | Exact case-sensitive path |
| Title | H1 title or filename if no H1 exists |
| Primary type | One taxonomy value |
| Secondary tags | Optional, controlled terms |
| Domain / module | Explicit owner or `Cross-cutting`; use `Unassigned` when unresolved |
| Document owner | Named role/team or `Unassigned`; do not invent a person |
| Declared authority | Exact authority/status claim or `None declared` |
| Audited disposition | One status from §3.3 |
| Governing / companion docs | Exact paths and relationship |
| ADR references | Exact ADR identifiers, or `None found` |
| Issue / PR references | Exact links found; do not assume referenced issues remain current |
| Baseline | Commit SHA and audit date |
| Inclusion rationale | Why the file is in scope, or why excluded |
| Findings | Finding IDs, severity and concise description |
| Remediation owner | Existing issue or proposed issue; unresolved if unknown |

Do not infer an owner from the last committer. Do not infer a normative status from a directory name. Mark unknown values explicitly.

## 6. Substantive review rubric

Score each applicable dimension:
- **2 — Adequate:** explicit, complete enough for the document's declared role, internally consistent and supported by evidence.
- **1 — Partial:** present but materially incomplete, ambiguous, stale, weakly evidenced or inconsistent in part.
- **0 — Missing / defective:** absent, materially incorrect, contradictory, or unusable for its declared purpose.
- **N/A — Not applicable:** explain why the dimension does not apply.

Do not calculate an overall percentage that hides critical failures. Any critical defect controls the disposition regardless of the arithmetic score.

| Dimension | Review questions |
|---|---|
| Authority and purpose | Is the role clear? Is normative authority explicit? Is the owner and intended audience known? |
| Scope and boundaries | Are included, excluded, deferred and conditional areas explicit and approved? Are ownership boundaries clear? |
| Provenance and precedence | Are parent specifications, ADRs, external sources and competing authorities identified? Are conflicts resolved explicitly? |
| Terminology and domain model | Are terms defined consistently? Are entities, relationships, ownership and invariants explicit? |
| Requirements quality | Are requirements stable, unambiguous, normative and objectively testable/reviewable? |
| Actors and controls | Are human/system actors, permissions, delegation, SoD and audit attribution covered where relevant? |
| Business rules and lifecycle | Are triggers, preconditions, calculations, state transitions, outputs, reversals and exceptions defined? |
| Data and persistence | Are ownership, provenance, precision, effective dating, immutability, retention and privacy covered where relevant? |
| Interfaces and integration | Are APIs, events, schemas, consumers, versioning, idempotency and compatibility obligations explicit where relevant? |
| Failure and recovery | Are validation, denial, concurrency, retries, duplicates, partial failure, reconciliation and recovery covered where relevant? |
| External obligations | Are authoritative sources, versions, dates, jurisdiction/entity applicability and translated requirements explicit where relevant? |
| Workflow and UX | Are workflow steps and UI interactions grounded in approved requirements and permissions where relevant? |
| Verification and traceability | Does each material requirement have an observable verification method and links to evidence? |
| Internal consistency | Are terms, states, numbers, ownership and cross-references consistent within the document? |
| Cross-document consistency | Does it agree with the current authority set? Are overlaps and contradictions resolved? |
| Maintenance | Is the revision history, review date, owner and change impact clear? |

## 7. Type-specific mandatory checks

### 7.1 Normative specifications

- State purpose, authority, owner, audience, scope and governing documents.
- Use stable requirement identifiers and precise normative language.
- Define relevant domain concepts, actors, rules, lifecycle, data, interfaces, security, failure and recovery.
- State applicability conditions, exclusions and deferred scope with rationale.
- Define objective verification obligations.
- Separate implementation status from required behaviour.

### 7.2 Module specifications

Apply all mandatory provisions in the Module Specification Standard, including its metadata, 16-section order, diagrams, provenance protocol, applicable wireframe requirements and document history. Audit the substance of each requirement; a CI structural pass is not sufficient evidence of module completeness.

Record any tension between module-level UI blueprint requirements and workflow-first UX sequencing as a cross-document finding. Do not resolve it by silently weakening either standard.

### 7.3 ADRs

Check context/problem, decision, considered alternatives, rationale, consequences, status, scope, affected contracts and supersession links. An ADR must not be used as a substitute for a complete domain or module specification.

### 7.4 API, data and event contracts

Check producer/consumer roles, authoritative ownership, identity and authority context, schema and version rules, validation, idempotency, ordering, retries, replay, errors, observability, security and lifecycle. Record unverified implementation facts separately.

### 7.5 Workflows and UX/UI

Check originating capability and requirement IDs, actors, permissions, preconditions, normal and exception paths, handoffs, state changes, accounting/data consequences, accessibility and recovery. UX/UI requirements must not invent backend capabilities or use hidden controls as an authorization boundary.

### 7.6 Conformance records

Check every status against a stable requirement ID, exact source paths, baseline commit, test/verification command and result, evidence link, review date and owning issue. Never accept `VERIFIED` without requirement-specific evidence.

### 7.7 Roadmaps and plans

Check that the document clearly identifies itself as non-normative, links to authoritative requirements, distinguishes approved scope from proposals, records dependencies and does not imply that planned work is implemented.

## 8. Finding severity and disposition

| Severity | Meaning | Required response |
|---|---|---|
| Critical | Could cause materially incorrect accounting, legal/regulatory treatment, security/authorization failure, data loss, or conflicting system-of-record authority | Stop dependent approval; escalate immediately; create or link P0 remediation |
| High | A core capability, domain boundary, workflow, module contract or important verification obligation is materially missing or contradictory | P0/P1 based on dependency and urgency; resolve before dependent design/implementation |
| Medium | Significant ambiguity, incomplete edge cases, weak traceability or stale companion material | Prioritised remediation; dependent work may proceed only with explicit constraint |
| Low | Local clarity, metadata, navigation or maintenance defect with limited behavioural risk | Batch with related maintenance |
| Observation | Improvement or unresolved question without proven defect | Record owner/decision path; do not create speculative implementation scope |

Every finding must state: ID, source path and section, evidence, defect, affected requirement/domain/module, consequence, severity, recommended disposition, existing issue/PR, duplicate search and owner/decision needed.

## 9. Cross-document conflict and duplication handling

1. Identify the exact competing statements and their paths/sections.
2. Identify each document's declared role, scope, status and governing source.
3. Check relevant ADRs and explicit precedence rules.
4. Do not choose the version that matches the code or the newest file by default.
5. Record the conflict as unresolved until an authorised decision or normative edit resolves it.
6. Choose one canonical home for duplicated requirements. Keep companion documents concise and linked.
7. Preserve historical decisions and migration rationale where they explain current constraints.
8. When documents overlap legitimately, define which owns requirements and which supplies examples, procedures, conformance or implementation detail.

## 10. Audit execution and quality control

1. Freeze and record the baseline commit.
2. Enumerate the complete Git tree, not only `docs/specs/`.
3. Discover candidates by both path and content.
4. Classify every candidate and record exclusions.
5. Read each in-scope document in full, including linked context where required.
6. Audit each document using the relevant type-specific criteria.
7. Cross-check material claims against governing standards, ADRs, external sources and companion documents.
8. Search existing issues and PRs before recommending remediation.
9. Have a second reviewer inspect all Critical/High findings and a sample of other dispositions.
10. Re-run inventory and link checks after changes. Record the new baseline separately; never overwrite historical evidence.

## 11. Completion conditions for issue #1432

The audit is complete only when:
- the inclusion rules and taxonomy are published
- all repository candidates have a disposition
- the inventory is reproducible from a recorded commit
- every in-scope document has a substantive, type-appropriate review
- every Critical/High finding has existing or new issue ownership, or a named decision owner and explicit blocker
- conflicts, duplicates, superseded documents and missing owners are visible
- the remediation register is prioritised and cross-linked
- independent review confirms that no candidate family was silently omitted

## 12. Revision history

| Date | Change | Reference |
|---|---|---|
| 2027-01-03 | Initial audit method for issue #1432. | #1432 |
