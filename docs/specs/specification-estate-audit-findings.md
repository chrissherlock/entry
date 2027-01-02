# Entry Specification Estate Audit Findings — Baseline Review

| Metadata | Details |
|---|---|
| Document role | Evidence-backed audit findings register. Not a normative product specification. |
| Audit issue | [#1432](https://github.com/chrissherlock/entry/issues/1432) |
| Audit method | [Specification Estate Audit Method](specification-estate-audit-method.md) |
| Candidate inventory | [Specification Estate Inventory](specification-estate-inventory.md) |
| Baseline | `b2aea848b3662793c02395f1c115ec2dc0a8059e` |
| Review date | 2027-01-03 |
| Review status | Initial cross-document findings. Full 410-candidate substantive audit remains in progress. |

## 1. Executive summary

The repository has a meaningful specification foundation. It includes a repository-wide authority standard, a module-specific standard, 12 canonical module specifications, a module ownership matrix, a substantial ADR set, API/event/security contracts, workflow and UX specifications, and implementation/conformance registers.

The initial review nevertheless identifies material governance and consistency defects. The most significant verified findings are:
1. ADR identifiers 0028 and 0029 are each assigned to two different decisions.
2. The module-specification standard requires module documents to contain direct UI/UX implementation blueprints, while the current programme requires business workflows and permissions to be specified before detailed UX/UI is derived.
3. The module-specification standard describes a complete, fully featured, production-grade target and calls for behaviour across additional jurisdictions, but the repository does not yet have a single verified approved capability/jurisdiction catalogue to constrain those requirements.
4. The cross-module contract document mixes normative contract language with current implementation/conformance state despite the authority standard requiring those concerns to be separated.
5. Books API documentation describes the module-instance identity header and signed producer proof as optional in places, while newer cross-module security ADRs define stronger producer, recipient, subject, actor, grant and resource-bound security context. The precise wire-contract relationship requires reconciliation.

These findings are not a complete audit verdict for every document. The inventory remains a candidate list until each candidate receives a content-derived disposition and substantive review.

## 2. Finding register

### F-1432-001 — Duplicate ADR identifiers 0028 and 0029

| Attribute | Value |
|---|---|
| Severity | HIGH |
| Disposition | Confirmed defect |
| Affected area | Architecture decision authority, cross-reference integrity, security and domain governance |
| Existing owner | [ #1442 — Assign unique permanent identifiers to all architecture decision records](https://github.com/chrissherlock/entry/issues/1442) |
| Baseline | `b2aea848b3662793c02395f1c115ec2dc0a8059e` |

**Evidence**

The ADR index `docs/adr/README.md` lists two different decisions under ADR-0028:
- `docs/adr/0028-build-integrate-or-defer-manufacturing-crm-hr.md` — Build, Integrate, or Defer Strategy for Manufacturing, CRM, and HR Domains.
- `docs/adr/0028-cross-module-service-authentication-and-credential-lifecycle.md` — Cross-Module Service Authentication and Credential Lifecycle.

It also lists two different decisions under ADR-0029:
- `docs/adr/0029-cross-module-delegation-and-producer-grants.md` — Cross-Module Delegation and Producer-to-Capability Grants.
- `docs/adr/0029-stock-perpetual-inventory-posting-through-books-api.md` — Stock Perpetual Inventory Posting Through the Books API.

**Why this is a defect**

An ADR identifier is a stable reference. Two decisions with the same identifier make references ambiguous, undermine provenance and can cause a reviewer or agent to load the wrong decision. The collision is especially material because the duplicate pairs include cross-module security and Stock posting architecture.

**Required disposition**

Assign unique, permanent identifiers to all four records as needed, update the ADR index, internal Markdown links, module specifications, security contracts, issue/PR references and any code comments or tests that refer to the old identifiers. Preserve decision history and do not change decision substance as part of renumbering.

**Verification**

- Repository-wide search returns exactly one ADR file and one index entry for each assigned identifier.
- All ADR links resolve to the intended decision.
- No references remain ambiguous.
- A link/reference validation check covers duplicate ADR identifiers.

### F-1432-002 — Module specification standard conflicts with workflow-first UX sequencing

| Attribute | Value |
|---|---|
| Severity | HIGH |
| Disposition | Confirmed sequencing/authority conflict |
| Affected area | Module specification standard, workflow specifications, UX/UI specifications and delivery dependencies |
| Existing owner | #1437 (workflow specifications), #1438 (workflow-derived UX/UI), #1440 (specification governance) |

**Evidence**

`docs/specs/module-specification-standard.md`:
- §1 defines module specifications as direct blueprints for frontend and UX designers/implementers, including screens, tabs, metrics, wireframes, field contracts and permission-to-UI mappings.
- §2 requires each module spec to describe the complete, fully featured module including v2 Daintree UI/UX.
- §4 §12 requires canonical routes, screen layouts, wireframes, role-to-UI matrices and field-by-field form contracts.
- §5 requires the author to ground module specifications in existing UI implementation paths.

The programme's intended sequence is:
- #1437: specify and validate end-to-end business workflows from approved domain/module/platform contracts.
- #1438: derive navigation, workspaces, screens and interaction states from those approved workflows and permissions.

**Why this is a defect**

The current standard can be read to require detailed screen-level decisions inside module specifications before the workflow workstream has established the complete business process. This risks screen-first design, duplicated UI authority and UI behaviour that is not traceable to approved workflow requirements.

**Required disposition**

Reconcile the module standard, UX architecture standard and workflow standard. Keep module specs responsible for module-owned functional/UI requirements and permission constraints, but make the workflow-to-UX dependency explicit. Put detailed cross-module navigation, screen composition and interaction design in the authoritative UX/UI specification where appropriate. Do not delete legitimate module-specific UI requirements or weaken accessibility/security requirements.

### F-1432-003 — Target module scope and jurisdictional applicability are not anchored to one approved catalogue

| Attribute | Value |
|---|---|
| Severity | HIGH |
| Disposition | Confirmed governance gap; exact affected requirement set to be completed by #1433 |
| Affected area | Product capability scope, module specifications, jurisdictional behaviour and external obligations |
| Existing owner | #1433 (capability taxonomy and external-obligation map) |

**Evidence**

`docs/specs/module-specification-standard.md` §2 requires a complete, fully featured, production-grade module, including capabilities not yet implemented. Section 4 §3 directs each module to define Australia plus other jurisdictions including NZ, UK, US, EU and Generic behaviour. The current canonical module inventory is 12 module specifications in `docs/specs/modules/README.md`.

The standard correctly states that missing implementation must not weaken requirements. However, the standard's broad target does not itself establish which capabilities, editions, legal entities, jurisdictions or effective dates Entry has approved.

**Why this is a defect**

Without an approved product-scope and applicability catalogue, authors can interpret the broad target as an instruction to specify capabilities or jurisdictional behaviour that Entry has not committed to support. The opposite risk also exists: a missing capability can be incorrectly labelled out of scope because it is not implemented.

**Required disposition**

#1433 must establish stable capability IDs and classify each capability as approved/current, approved/planned, explicitly deferred, excluded or unresolved. It must define jurisdiction/entity/edition applicability and trace authoritative external obligations. The module standard must refer to that catalogue rather than imply universal jurisdictional commitments.

### F-1432-004 — Cross-module contract conformance document combines normative and conformance roles

| Attribute | Value |
|---|---|
| Severity | HIGH |
| Disposition | Confirmed role/classification defect; detailed split design required |
| Affected area | Shared platform/event contracts, conformance evidence, module integration |
| Existing owner | #1434 (normative shared-platform contracts), #1436 (conformance and technical-contract reconciliation) |

**Evidence**

`docs/specs/cross-module-contract-conformance.md`:
- H1 title: `Cross-Module Contract Conformance Specification`.
- Opening statement: says the document defines the canonical module contract registry, versioned event envelope rules, producer trust boundaries and CI conformance suite.
- §1 describes the current source registry and actual producer categories, including a hybrid Payroll path and Stock distinctions.
- Subsequent sections contain implementation status, source-backed producer/consumer facts, acceptance progress and conformance records.

The repository-wide authority standard says a specification defines required behaviour, while a conformance/implementation audit records which requirements current software satisfies. It also says observed source behaviour is evidence, not authority.

**Why this is a defect**

The document has both a normative contract role and a current-state audit role. Readers cannot reliably tell which statements define the required target and which merely describe current implementation. This makes it possible for implementation status or a temporary hybrid path to be mistaken for a normative architecture decision.

**Required disposition**

Separate the stable normative contract registry/envelope/producer requirements from current producer inventories, conformance status, source evidence and remediation records. Retain links and history. Coordinate the split with #1104, #1109, #1434 and #1436; do not duplicate their ownership.

### F-1432-005 — Books API producer identity and cross-module security contract is ambiguous

| Attribute | Value |
|---|---|
| Severity | HIGH |
| Disposition | Confirmed documentation ambiguity; final target wire contract requires architecture reconciliation |
| Affected area | Books API, module identity, producer proof, delegated authority and receiver enforcement |
| Existing owner | #1104, #1434 and #1436 |

**Evidence**

`docs/api/books-v1.md` §1 describes `X-Module-Guid` as optional. The ledger-events contract later describes a server-generated `X-Entry-Module-Auth` proof for the canonical producer key, optional module GUID and idempotency key.

Newer security decisions state:
- ADR-0028 distinguishes immediate service authentication, initiating-principal context and producer proof, and says service identity, subject and delegation must be explicit.
- ADR-0029 requires a grant to bind grantee service, recipient, action, tenant/resource scope and subject/delegation.
- ADR-0030 requires receiver-side evaluation of caller, initiating principal, delegation, producer grant, recipient resource scope and domain invariants.
- ADR-0031 requires the security envelope to bind tenant, initiating subject, immediate actor, producer, exact recipient, operation/event, resource scope, grant/delegation references, lineage, validity, proof ID, idempotency identity and payload digest.

**Why this is a defect**

The API reference still presents producer identity as a comparatively narrow optional module-GUID/header concern. It does not clearly explain how that existing Books v1 header/proof contract relates to the newer subject/actor/recipient/delegation envelope requirements. Implementers can follow different documents and produce incompatible assumptions.

**Required disposition**

#1104/#1434 must select and document the canonical wire contract, credential/context separation, required module-instance identity semantics, exact recipient binding and migration/compatibility rules. #1436 must reconcile the Books API reference, OpenAPI, producer authority spec, security architecture and source conformance. This finding does not prejudge whether module GUID is mandatory for every event; that decision must follow the approved ownership and trust model.

### F-1432-006 — Historical plans and earlier module designs need explicit authority disposition

| Attribute | Value |
|---|---|
| Severity | MEDIUM |
| Disposition | Confirmed inventory/review requirement; individual documents not yet adjudicated |
| Affected area | Historical plans, completed implementation plans, module/domain specifications |
| Existing owner | #1432, #1435 and #1440 |

**Evidence**

The repository contains a large `devdocs/plans/completed/` collection, including earlier module specifications and architecture plans for Payables, Payroll, Projects, Treasury, Loan and Lease. Canonical current module specifications also exist under `docs/specs/modules/`.

**Why this requires audit**

The completed folder name communicates delivery lifecycle, not necessarily whether the document is historical, superseded, explanatory or still relied upon as a source of requirements. Earlier specifications may contain valid decisions or unique domain detail that current specifications must preserve. They may also contain superseded assumptions.

**Required disposition**

Review each historical plan, identify its current authority relationship, preserve unique rationale, and label it as historical/companion/superseded where appropriate. Link it to the current canonical document and do not delete it merely because it is old.


### F-1432-007 — Canonical module specifications lack a consistent stable requirement-ID scheme

| Attribute | Value |
|---|---|
| Severity | HIGH |
| Disposition | Confirmed traceability defect |
| Affected area | All 12 canonical module specifications, conformance mapping, workflow and UX traceability |
| Existing owner | #1435 (module specification completion), #1439 (end-to-end requirement traceability) |

**Evidence**

The Specification Authority and Conformance Standard §4 requires unique, stable requirement identifiers. A pattern review of all 12 canonical module specification files found no consistent requirement-ID scheme. The search checked common requirement namespaces such as REQ, FR, NFR, SEC, ACC, BR, WF, UX, DATA and API. Isolated identifiers such as `INV-44`, `INV-001` and `INV-2026` occur in Books, Payables and Receivables material, but they are not a coherent module requirement catalogue.

**Why this is a defect**

Without stable requirement IDs, module requirements cannot be reliably traced to architecture decisions, workflows, UI interactions, implementation issues and verification evidence. Section numbering and prose references are not a durable substitute for requirement identity.

**Required disposition**

#1435 must introduce a consistent requirement-ID scheme for normative module requirements and apply it without changing requirement meaning. #1439 must define the cross-document traceability model and populate requirement-to-workflow/UI/implementation/test links. Preserve IDs across edits and moves. Do not assign IDs to implementation observations as if they were normative requirements.

### F-1432-008 — Jurisdiction support and verification status are mixed into a scope document without a clear conformance boundary

| Attribute | Value |
|---|---|
| Severity | MEDIUM |
| Disposition | Confirmed document-role ambiguity |
| Affected area | Tax jurisdiction scope, external obligations, module applicability and conformance evidence |
| Existing owner | #1433 (capability/jurisdiction catalogue), #1436 (conformance status reconciliation) |

**Evidence**

`docs/specs/tax-jurisdictions-spec.md` is titled "Supported Tax Jurisdictions, Presets & Test Vectors". Its first section combines jurisdiction scope, tax presets and status values such as `Verified` and `Configurable (unverified for statutory filing)`. It lists Australia, United Kingdom, United States and Custom/Other, while the Module Specification Standard §4 §3 also names NZ and EU as jurisdictional behaviour to specify.

The tax document does not establish a clear per-claim source commit, exact verification run and evidence link for each `Verified` status in the opening matrix.

**Why this is a defect**

Approved jurisdiction scope, normative tax behaviour and current implementation/conformance status are different concerns. Combining them makes it unclear whether a jurisdiction is an approved Entry commitment, a configurable capability, an implementation claim or a statutory-compliance assertion.

**Required disposition**

#1433 must establish the approved jurisdiction/entity/edition applicability catalogue and trace authoritative obligations. #1436 must move implementation support and verification status into a dated conformance record with exact evidence. The normative tax specification must retain complete target requirements only for approved scope and explicit deferrals.



### F-1432-009 — Accepted cross-module security architecture cites ADR decisions still labelled as proposed

| Attribute | Value |
|---|---|
| Severity | HIGH |
| Disposition | Confirmed internal authority/status contradiction |
| Affected area | Cross-module authentication, delegation, receiver enforcement and security-envelope architecture |
| Existing owner | #1104 (security architecture), #1434 (shared-platform contract), #1436 (conformance reconciliation), [#1445 (ADR status reconciliation)](https://github.com/chrissherlock/entry/issues/1445) |

**Evidence**

`docs/specs/cross-module-security-architecture.md` declares itself an "Accepted — normative runtime contract" and identifies ADR-0028 through ADR-0032 and ADR-0036 as the accepted decision set.

The full ADR index and 43 ADR files were compared for metadata status and decision heading. Confirmed examples include:
- ADR-0015 and ADR-0020: the index says `Accepted & Implemented`, but the files say `Proposed`.
- ADR-0028 Security and ADR-0029 Security: the index says `Proposed`, but the files say `Accepted`; both decision headings still say `Decision (proposed)`.
- ADR-0029 Stock: the index says `Proposed — implementation and acceptance pending #1110`, but the file says `Accepted design` and tracks delivery separately.
- ADR-0030: the index says `Proposed`, but the file says `Accepted` and the decision heading says `Decision (accepted)`.
- ADR-0031 and ADR-0032: the index says `Proposed`, but the files say `Accepted` while their decision headings still say `Decision (proposed)`.
- ADR-0037: the index says `Accepted & Implemented`, but the file says `Accepted — partially implemented` and records open schema-registry work under #1269.

**Why this is a defect**

The accepted architecture claims to rely on decisions that the ADR bodies still label as proposed. Reviewers cannot tell whether each decision was accepted in full, partially accepted, superseded or left open. The ADR index, individual records and companion security specification make different approval claims. This weakens the authority of the cross-module security contract and can leave implementers relying on unapproved details.

**Required disposition**

Reconcile each ADR's status, decision heading, open questions and consequences with the recorded #1104 outcome. If a decision was accepted, remove stale proposal wording and record the accepted decision and any deferred questions accurately. If it was not accepted, narrow the companion security specification's authority and identify the unresolved decision. Preserve the decision history.

**ADR reconciliation work:** [#1445 — Reconcile ADR approval status, decision text and central index](https://github.com/chrissherlock/entry/issues/1445) now owns the complete status and decision-heading correction. [#1442](https://github.com/chrissherlock/entry/issues/1442) separately owns identifier uniqueness and renumbering.

### F-1432-010 — Resource-subrole specification declares executable source code as its canonical source of truth

| Attribute | Value |
|---|---|
| Severity | HIGH |
| Disposition | Confirmed authority-boundary conflict |
| Affected area | Capability vocabulary, Permission DAG, SoD, role composition and module authorization |
| Existing owner | #1434 (shared-platform contracts), #1435 (module specifications), #1439 (traceability), #1440 (specification governance) |

**Evidence**

`docs/specs/resource-subroles-catalog.md` declares itself a "Normative Reference" but also states:

`Canonical Source of Truth: src/models/auth/permission-graph.js`

It then describes the live capability and subrole counts as facts from the executable registry.

The Specification Authority and Conformance Standard §2 says implementation is evidence, not the source of intended requirements. Its §3 separates normative specifications from implementation.

**Why this is a defect**

If the code registry is treated as the authority, a code change can silently alter the permitted capability model without a reviewed specification change. The normative catalogue and executable registry can drift, and a reviewer cannot determine which one controls when they disagree.

**Required disposition**

Define the normative capability/subrole requirements and stable identifiers in the approved specification. Treat the executable registry as the implementation representation that must conform to those requirements. Add a bidirectional conformance check and an explicit exception process for approved capability changes. Retain code as the runtime source for what is currently loaded, not the authority for what Entry requires.



### F-1432-011 — Cross-module current-state inventories are not consistently pinned to the source state they describe

| Attribute | Value |
|---|---|
| Severity | MEDIUM |
| Disposition | Confirmed evidence-freshness defect |
| Affected area | Cross-module producer inventory, initiating-principal provenance, interaction registry and conformance claims |
| Existing owner | #1434 (shared-platform contracts), #1436 (conformance reconciliation), #1439 (traceability) |

**Evidence**

- `docs/specs/trusted-event-initiating-principal-inventory.md` says it is a current-state source inventory reviewed against `main` on 2026-12-29. Issue #1102 was closed on 2026-12-30 with a documented implementation across additional producer paths and Books ingress/provenance enforcement. The inventory's review predates that completion.
- `docs/specs/cross-module-producer-trace-register.md` declares its 83-interaction counts verified against `main` and identifies registry version 2.3.0, but does not pin the source commit SHA or audit date in its opening metadata.

**Why this is a defect**

A mutable branch name and a registry version alone do not identify the complete source state used for a conformance claim. A current-state inventory reviewed before a material issue closes may no longer represent the current producer landscape. Readers cannot reproduce or safely rely on the stated status.

**Required disposition**

#1436 must assign each conformance/current-state register an exact source commit, review date, evidence/test references and freshness rule. Re-audit the initiating-principal inventory against the post-#1102 source state, reconcile Stock/Payroll and other producer classifications, and record remaining non-outbox audit adoption separately. Keep normative target requirements in the governing contracts.


### F-1432-012 — Canonical module specifications embed implementation/conformance status despite the module registry's authority boundary

| Attribute | Value |
|---|---|
| Severity | HIGH |
| Disposition | Confirmed cross-document authority inconsistency |
| Affected area | All canonical module specifications, module-specification authority, implementation/conformance records |
| Existing owner | #1435 (normative module specifications), #1436 (implementation conformance reconciliation) |

**Evidence**

`docs/specs/modules/README.md` explicitly states:
- each module specification defines the complete normative target contract independently of current implementation;
- implementation status, source-backed producer state and conformance evidence belong in linked registers and audits, not in normative requirements;
- the Cross-Module Accounting Posting Rules Register centrally audits posting behaviour and implementation status.

Individual module specifications nevertheless contain current-state implementation claims, including:
- `entry-assets.md`: "Current implementation status — Treasury and Tax boundaries" and jurisdiction rows titled "Key Rules Implemented in Entry.Assets".
- `entry-investments.md`: "Current implementation status — module edges" and "Key Rules Implemented in Entry.Investments".
- `entry-lease.md`: "Current cross-module implementation status (source review 2026-12-29)" and source-verified producer/receiver status.
- `entry-loan.md`: "Current implementation status — cross-module edges" and "Key Rules Implemented in Entry.Loan".
- `entry-pay.md`: current implementation status and explicit not-implemented external integrations.
- `entry-projects.md`: current implementation-status subsections, delivery dispositions such as IMPLEMENTED/verified, and source-backed hand-off claims.
- `entry-payables.md`: current implementation status for module edges.

The module specification standard also requires source-audit/provenance metadata, but that does not make the current implementation state part of the normative target contract.

**Why this is a defect**

Current implementation claims become stale as code and PRs change. Their presence inside normative module specifications can cause readers to mistake a partial or historical implementation state for the required target behaviour, or to edit requirements to match a transient implementation. It also duplicates the central conformance register and can produce conflicting status claims.

**Required disposition**

#1435 must preserve normative business rules and target requirements while removing or clearly separating current-state implementation/conformance sections. #1436 must reconcile those sections into dated conformance registers with exact baseline commits, tests, source evidence and issue links. Keep source-audit provenance only where it establishes the document's review history; it must not be treated as proof of conformance.

## 3. Structural review of canonical module specifications

The 12 canonical files listed by `docs/specs/modules/README.md` were checked for the Module Specification Standard's visible structural baseline.

| Structural check | Initial result | Limitation |
|---|---|---|
| Canonical module inventory | 12 module specification paths listed | Must reconcile with live module registry and approved product scope |
| 16 ordered section headings | Present in the 12 reviewed files | Structural presence does not prove substantive completeness |
| UML-informed Mermaid diagrams | Six or more Mermaid blocks found in reviewed module files | Diagram semantics and correctness not yet audited |
| SVG workbench wireframe reference | Present in reviewed module files | Wireframe correctness/accessibility and workflow traceability not yet audited |
| Document history section | Present in reviewed module files | Provenance and history accuracy not yet verified |
| Source audit metadata | Present in reviewed module files | Audit freshness and actual source coverage need review |

The module files were:
- `docs/specs/modules/entry-assets.md`
- `docs/specs/modules/entry-books.md`
- `docs/specs/modules/entry-investments.md`
- `docs/specs/modules/entry-lease.md`
- `docs/specs/modules/entry-loan.md`
- `docs/specs/modules/entry-pay.md`
- `docs/specs/modules/entry-payables.md`
- `docs/specs/modules/entry-projects.md`
- `docs/specs/modules/entry-receivables.md`
- `docs/specs/modules/entry-stock.md`
- `docs/specs/modules/entry-tax.md`
- `docs/specs/modules/entry-treasury.md`

This is a structural check only. It does not assign COMPLIANT status to any module specification.

## 4. Existing work ownership crosswalk

| Finding | Existing issue / workstream | Required handling |
|---|---|---|
| F-1432-001 | #1442 | Renumber duplicate ADR identifiers and repair references |
| F-1432-002 | #1437, #1438, #1440 | Resolve standard sequencing and authority in the governance/UX work |
| F-1432-003 | #1433 | Establish approved capability and jurisdiction scope |
| F-1432-004 | #1434, #1436, #1109 | Separate normative event contracts from implementation/conformance records |
| F-1432-005 | #1104, #1434, #1436 | Reconcile security envelope, Books API and producer contracts |
| F-1432-006 | #1432, #1435, #1440 | Audit historical artefacts and mark authority/supersession |

## 5. Audit completeness status

| Audit component | Status |
|---|---|
| Audit method | Drafted and reviewed against representative document types |
| Markdown candidate enumeration | Complete for the baseline Git tree: 286 files |
| Non-Markdown candidate enumeration | 43 documentation/visual/schema files, 47 shared identity/authorization/ERP source files and 34 UX DSL/PDF/screenshot artefacts |
| Total candidate records | 410 |
| Exact content-derived titles / declared authority / ownership | Incomplete |
| Machine-readable registry and contract content review | Incomplete |
| Full ADR review and decision-reference validation | Incomplete |
| Full module-specification substantive review | Incomplete |
| Full cross-cutting specification review | Incomplete |
| Historical plan disposition | Incomplete |
| Per-document findings and dispositions | Incomplete |
| Prioritised remediation issue reconciliation | Incomplete |
| Independent completeness review | Not started |

## 6. Revision history

| Date | Change | Reference |
|---|---|---|
| 2027-01-03 | Initial evidence-backed cross-document findings at baseline commit. | #1432 |
