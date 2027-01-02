# Entry Specification Estate Audit Findings — Baseline Review

| Metadata | Details |
|---|---|
| Document role | Evidence-backed audit findings register. Not a normative product specification. |
| Audit issue | [#1432](https://github.com/chrissherlock/entry/issues/1432) |
| Audit method | [Specification Estate Audit Method](specification-estate-audit-method.md) |
| Candidate inventory | [Specification Estate Inventory](specification-estate-inventory.md) |
| Baseline | `b2aea848b3662793c02395f1c115ec2dc0a8059e` |
| Review date | 2027-01-03 |
| Review status | Initial cross-document findings. Full 329-candidate substantive audit remains in progress. |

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
| Existing owner | No existing issue found in the targeted open-issue search; create a dedicated remediation issue |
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
| F-1432-001 | No matching open issue found in targeted search | Create dedicated ADR identifier remediation issue |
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
| Non-Markdown candidate enumeration | Initial path-based set: 43 files |
| Total candidate records | 329 |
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
