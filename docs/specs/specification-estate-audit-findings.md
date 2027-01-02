# Entry Specification Estate Audit Findings — Current-Main Review

| Metadata | Details |
|---|---|
| Document role | Evidence-backed audit findings register. Not a normative product specification. |
| Audit issue | [#1432](https://github.com/chrissherlock/entry/issues/1432) |
| Audit method | [Specification Estate Audit Method](specification-estate-audit-method.md) |
| Candidate inventory | [Specification Estate Inventory](specification-estate-inventory.md) |
| Historical review baseline | `b2aea848b3662793c02395f1c115ec2dc0a8059e` |
| Current tree refresh | `b22bede14113e7b9f6c6cbd43727092fda5e0657` (2027-01-03) |
| Review date | 2027-01-03 |
| Review status | Ten evidence-backed cross-document findings; full 370-candidate substantive audit remains in progress. |

## 1. Executive summary

The repository has a meaningful specification foundation. It includes a repository-wide authority standard, a module-specific standard, 12 canonical module specifications, a module ownership matrix, a substantial ADR set, API/event/security contracts, workflow and UX specifications, and implementation/conformance registers.

The initial review and current-main refresh identify material governance and consistency defects. The ten recorded findings are:

1. ADR identifiers 0028 and 0029 are each assigned to two different decisions.
2. The module-specification standard conflicts with workflow-first UX sequencing.
3. Approved product capability and jurisdictional scope are not anchored to one verified catalogue.
4. The cross-module contract conformance document mixes normative requirements with implementation status.
5. Books API producer identity and cross-module security contract language is ambiguous.
6. Historical plans and earlier module designs need explicit authority/supersession disposition.
7. The configuration/secret-management specification mixes normative requirements with implementation status.
8. Nine canonical module specifications embed current implementation status in normative documents.
9. ADR index, file lifecycle metadata and decision headings disagree about approval/implementation state.
10. The UI-DSL registry violates its own JSON Schema, and the current verifier does not detect it.

These findings are not a complete audit verdict for every document. The inventory remains a candidate list until each candidate receives a content-derived disposition and substantive review.

## 2. Finding register

### F-1432-001 — Duplicate ADR identifiers 0028 and 0029

| Attribute | Value |
|---|---|
| Severity | HIGH |
| Disposition | Confirmed defect |
| Affected area | Architecture decision authority, cross-reference integrity, security and domain governance |
| Existing owner | [#1442 — Assign unique permanent ADR identifiers and migrate all references](https://github.com/chrissherlock/entry/issues/1442) |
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



### F-1432-007 — Configuration architecture specification mixes normative requirements with implementation status

| Attribute | Value |
|---|---|
| Severity | MEDIUM |
| Disposition | Confirmed authority/conformance separation defect |
| Affected area | Configuration and secret-management architecture, specification authority, implementation conformance |
| Existing owner | #1434 (shared-platform normative contracts) and #1436 (conformance/technical-contract reconciliation); originating implementation work #1132 |

**Evidence**

- `docs/specs/configuration-and-secret-management-architecture.md` declares `Status: Implemented and verified (architecture plus alpha conformance controls)`.
- The document's sections identify current source files, current storage paths and current implementation symbols, and label subsections with implementation workstream acceptance identifiers (for example `AC-01.1`, `AC-02.1`, and `AC-04.3`).
- The companion [ADR-0042](../adr/0042-configuration-and-secret-management-architecture.md) records the architecture decision, while issue #1132 and its merged implementation work provide delivery/conformance evidence.

**Why this is a defect**

The authority standard requires normative requirements and implementation/conformance status to remain distinct. A specification can name authoritative components and define required boundaries, but a single `Implemented and verified` status and source-backed current-state assertions make it difficult to distinguish the target contract from evidence that the current implementation satisfies it. The problem is document-role clarity, not a finding that the underlying security controls are necessarily incorrect.

**Required disposition**

Keep the architecture decision and required configuration/secret controls in the normative specification. Move current source-path inventories, implementation status, test evidence and acceptance progress to a linked conformance register. Preserve useful source references as explanatory implementation notes only where they do not define or imply normative authority. Reconcile against #1132 before changing any security requirement.

**Verification**

- Normative specification has a clear authority/status declaration independent of implementation.
- Every implementation claim is moved to or linked from an evidence-backed conformance record.
- No requirement is weakened or inferred from current source behaviour.
- #1434 and #1436 record the exact disposition and any remaining work.



### F-1432-008 — Nine canonical module specifications embed current implementation status in normative documents

| Attribute | Value |
|---|---|
| Severity | HIGH |
| Disposition | Confirmed cross-document authority/conformance conflict |
| Affected area | Canonical module specifications, implementation conformance, module specification standard |
| Existing owner | #1435 (normative module specifications), #1436 (conformance reconciliation), #1440 (governance) |

**Evidence**

A current-main content review of all 12 files listed by `docs/specs/modules/README.md` confirmed that each contains the 16 numbered top-level sections in order. However, nine of the 12 also contain explicit current-implementation-status sections or reconciliation headings inside the normative module document:

- `docs/specs/modules/entry-assets.md` — “Current implementation status”
- `docs/specs/modules/entry-investments.md` — “Current implementation status”
- `docs/specs/modules/entry-lease.md` — “Current cross-module implementation status”
- `docs/specs/modules/entry-loan.md` — “Current implementation status”
- `docs/specs/modules/entry-pay.md` — “Current implementation status”
- `docs/specs/modules/entry-payables.md` — “Current implementation status”
- `docs/specs/modules/entry-projects.md` — two “Current implementation status” sections
- `docs/specs/modules/entry-tax.md` — “Current implementation reconciliation”

The other three reviewed module specifications (Books, Receivables and Treasury) did not contain those explicit status headings in the reviewed text. This review confirms heading/section structure only; it does not establish substantive module compliance.

**Why this is a defect**

The active Module Specification Standard §2 directs implementation status into linked central conformance records and says module specifications are normative target contracts. The repository-wide authority standard likewise separates required behaviour from observed implementation. Embedding current-state status in nine module specifications creates a competing, duplicated conformance source that can become stale or be mistaken for a requirement boundary.

**Required disposition**

For each affected module, retain normative target requirements in the module specification and migrate current implementation findings to the authoritative conformance register(s). Replace removed status content with precise links to those registers. Preserve source evidence and unresolved implementation gaps; do not delete requirements or weaken target behaviour. #1435 and #1436 must agree on the canonical status location and module-by-module migration.

**Verification**

- All 12 module specifications remain structurally valid under the agreed standard.
- No current implementation status is duplicated in normative module specifications unless the standard explicitly permits a clearly separated, non-authoritative note.
- Every migrated status claim maps to a requirement and exact evidence in the canonical conformance register.
- No implementation gap disappears during migration.



### F-1432-009 — ADR index, decision headings and file lifecycle metadata disagree

| Attribute | Value |
|---|---|
| Severity | HIGH |
| Disposition | Confirmed ADR authority/status inconsistency |
| Affected area | Architecture decision authority, approval lifecycle, implementation/conformance separation |
| Existing owner | [#1445 — Reconcile ADR approval status, decision text and central index](https://github.com/chrissherlock/entry/issues/1445); identifier collisions remain separately owned by #1442 |

**Evidence**

Issue #1445 records current examples where the ADR index, file metadata and decision text disagree:

- ADR-0015 and ADR-0020: index says Accepted & Implemented; individual files say Proposed.
- ADR-0028 (cross-module service authentication) and ADR-0029 (cross-module delegation): index says Proposed; files say Accepted while decision headings still say “Decision (proposed)”.
- ADR-0029 (Stock): index says Proposed with implementation/acceptance pending; file says Accepted design and tracks implementation separately.
- ADR-0030: index says Proposed; file says Accepted and “Decision (accepted)”.
- ADR-0031 and ADR-0032: index says Proposed; files say Accepted while decision headings remain “Decision (proposed)”.
- ADR-0037: index says Accepted & Implemented; file says Accepted — partially implemented.

**Why this is a defect**

An ADR's approval state determines whether it is a binding architectural decision. The index, file metadata and decision body currently communicate inconsistent states. This is distinct from duplicate identifiers (F-1432-001/#1442) and requires a canonical lifecycle model that separates architectural acceptance from implementation completion.

**Required disposition**

Complete the ADR status reconciliation under #1445. Define the permitted lifecycle states and align every ADR file, decision heading and index entry without changing decision substance. Keep implementation status in conformance evidence and preserve the decision history.

**Verification**

- Every ADR file has one valid lifecycle state and coherent decision heading.
- The central index matches the file metadata and decision text.
- Accepted architecture is distinguishable from implementation completion.
- A deterministic check detects status/index disagreement.
- Duplicate identifiers are handled independently under #1442.



### F-1432-010 — UI-DSL registry data violates its own JSON Schema

| Attribute | Value |
|---|---|
| Severity | HIGH |
| Disposition | Confirmed machine-readable contract inconsistency |
| Affected area | UI-DSL registry, schema validation, canonical screen provenance and UX conformance |
| Existing owner | #1062 (canonical screen coverage and registry update); #1048 owns the existing verifier and should be consulted for the proportionate schema check |

**Evidence**

- `devdocs/ui-dsl/schema/registry.schema.json` declares each `screens[]` item must contain `id`, `specFile`, `version`, `status`, `specSha256` and `outputFiles`.
- The current `devdocs/ui-dsl/registry.json` contains two screen entries (`auth.shell` and `payables.workbench`), and neither entry contains the required `status` property.
- `tools/check-ui-dsl.js` does not load or validate `registry.schema.json`; its current source has no registry-schema validation path.

**Why this is a defect**

The published registry fails the required shape declared by its own schema. The current UI-DSL lint/verifier therefore does not enforce this machine-readable contract. This weakens the claimed registry/provenance assurance and permits schema drift to pass the existing verifier.

**Required disposition**

Reconcile the registry and schema under the existing UI-DSL screen/registry workstream. Add the required status field with an evidence-backed lifecycle value for each registered screen, or revise the schema only through an explicit, justified contract decision. Add deterministic validation of the registry against its schema to the existing verifier/CI path. Do not mark screens implemented or verified merely to satisfy the schema.

**Verification**

- Every registry entry validates against the checked-in registry schema.
- A negative test proves a missing required field is rejected.
- `npm run lint:ui-dsl` fails on an invalid registry and passes on the corrected registry.
- Screen lifecycle values match the actual evidence and do not overstate implementation.

## 3. Structural review of canonical module specifications

The 12 canonical files listed by `docs/specs/modules/README.md` were checked for the Module Specification Standard's visible structural baseline. All 12 contain the 16 numbered top-level sections in order. This structural pass also identified F-1432-008: nine files contain explicit current-implementation-status sections within the normative module specification.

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
| F-1432-001 | #1442 | Assign unique permanent ADR identifiers and migrate all references |
| F-1432-002 | #1437, #1438, #1440 | Resolve standard sequencing and authority in the governance/UX work |
| F-1432-003 | #1433 | Establish approved capability and jurisdiction scope |
| F-1432-004 | #1434, #1436, #1109 | Separate normative event contracts from implementation/conformance records |
| F-1432-005 | #1104, #1434, #1436 | Reconcile security envelope, Books API and producer contracts |
| F-1432-006 | #1432, #1435, #1440 | Audit historical artefacts and mark authority/supersession |
| F-1432-007 | #1434, #1436, #1132 | Separate configuration architecture requirements from current implementation/conformance evidence |
| F-1432-008 | #1435, #1436, #1440 | Migrate embedded module implementation-status content to canonical conformance registers |
| F-1432-009 | #1445; coordinate #1442 | Reconcile ADR index, decision text and file lifecycle metadata |
| F-1432-010 | #1452; coordinate #1062 and #1048 | Make UI-DSL registry satisfy and be validated against its own schema |

## 5. Audit completeness status

| Audit component | Status |
|---|---|
| Audit method | Drafted and reviewed against representative document types |
| Markdown candidate enumeration | Complete for historical baseline: 286 files; refreshed current main: 292 files |
| Non-Markdown candidate enumeration | 43 historical candidates retained + 35 additional machine-readable candidates found in current main = 78; content-derived disposition pending |
| Total candidate records | 370 current candidates (292 Markdown + 78 non-Markdown); content-based scope disposition pending |
| Exact content-derived titles / declared authority / ownership | Incomplete |
| Machine-readable registry and contract content review | Incomplete |
| Full ADR review and decision-reference validation | Incomplete |
| Module-specification structural review | Complete for 12 files; 9 status-section conflicts identified |
| Full module-specification substantive review | Incomplete |
| Full cross-cutting specification review | Incomplete |
| Historical plan disposition | Incomplete |
| Per-document findings and dispositions | Incomplete; ten cross-document findings recorded, new current-main additions reviewed only at initial disposition level |
| Prioritised remediation issue reconciliation | Incomplete |
| Independent completeness review | Not started |

## 6. Revision history

| Date | Change | Reference |
|---|---|---|
| 2027-01-03 | Initial evidence-backed cross-document findings at historical baseline. | #1432 |
| 2027-01-03 | Refreshed current-main baseline, added F-1432-007 and reconciled six newly added Markdown candidates. | #1432 |
| 2027-01-03 | Reviewed all 12 canonical module files for section order and embedded implementation-status sections; added F-1432-008. | #1432 |
| 2027-01-03 | Added 35 further machine-readable candidates discovered by current-main path scan; total candidate count is 370 pending final disposition. | #1432 |
| 2027-01-03 | Reconciled ADR status/index inconsistencies to existing remediation owner #1445; added F-1432-009. | #1432 |
| 2027-01-03 | Validated UI-DSL registry against its declared JSON Schema and recorded missing required status fields plus absent verifier enforcement as F-1432-010. | #1432 |
