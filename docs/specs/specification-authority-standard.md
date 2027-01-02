# Entry Specification Authority and Conformance Standard

| Metadata | Details |
| :--- | :--- |
| **Document Level** | Level 2 — Cross-Cutting Normative Standard |
| **Status** | Active |
| **Applies To** | Every document in `docs/specs/` and every document explicitly designated as a specification elsewhere in the repository |
| **Owner** | Entry architecture and engineering governance |
| **Related Standards** | [Module Specification Standard](module-specification-standard.md), [Architecture Decision Records](../adr/README.md) |

## 1. Purpose

This standard defines what a specification means in Entry. It prevents authors, reviewers, developers and AI agents from confusing required system behaviour with current implementation behaviour.

A specification is an authoritative engineering contract. It defines what Entry is required to do, the conditions under which it must do it, the constraints it must preserve, and the evidence that will demonstrate conformance.

A specification is not a description of whatever the current code happens to do. Existing code, tests, database schemas, APIs and user interfaces are evidence about implementation. They do not silently amend or reduce the requirements.

## 2. Normative authority

Unless a document explicitly declares a narrower role, a specification is normative for the scope it governs.

- **Requirements lead implementation.** Implementation MUST satisfy the applicable specification. A missing, incomplete or incorrect implementation is a conformance gap.
- **Implementation does not rewrite requirements.** Authors MUST NOT weaken, omit, defer or redefine a requirement merely because the current code does not support it.
- **Tests verify requirements.** Tests MUST trace to requirements or explicitly identified technical invariants. Existing tests do not define the complete required behaviour and do not prove standards or business-domain conformance by their existence alone.
- **Observed behaviour is evidence, not authority.** Source code, runtime output, schemas, routes, event producers and UI screens establish what exists today. Record those facts in implementation audits and conformance records.
- **Changes to requirements are deliberate.** A specification change MUST state the reason, scope, impact, dependencies and migration or compatibility consequences. Record material decisions in the applicable ADR and document history.
- **Conflicts are explicit.** If specifications conflict, do not choose whichever matches the code. Identify the authority and scope of each document, apply the documented precedence rules, and resolve the conflict through a reviewed specification or ADR change.

## 3. Required separation of concerns

Keep these artefacts distinct. They may link to each other, but they answer different questions.

| Artefact | Question it answers | Authority |
| :--- | :--- | :--- |
| Specification | What MUST the system do? | Normative requirements contract |
| Architecture decision record (ADR) | Which material design decision was made, why, and what alternatives were rejected? | Normative decision within its stated scope |
| Implementation | What behaviour does the current software execute? | Executable system; not the source of intended requirements |
| Conformance / implementation audit | Which requirements does the implementation satisfy, partially satisfy, or fail? What evidence supports that status? | Evidence-based status record |
| Test and verification suite | What requirement or invariant was tested, how, and with what result? | Verification evidence within stated coverage |
| Roadmap / issue | What work is planned, owned, sequenced or tracked to close a gap? | Delivery and work-management record |

Never turn a requirement into a non-requirement by labelling it `PLANNED`, `NOT IMPLEMENTED` or `OUT OF SCOPE` in an implementation-status table. A genuine product or domain boundary belongs in the normative scope definition and requires an explicit rationale and approval where it changes an existing commitment.

## 4. Required content of a specification

The depth and structure depend on the subject, but every substantive specification MUST define the following where relevant:

1. **Purpose and authority** — the problem, intended outcome, document status, owner, scope and governing documents.
2. **Normative requirements** — unique, stable identifiers and precise MUST, MUST NOT and SHOULD statements. Avoid ambiguous aspirations.
3. **Domain model** — concepts, entities, relationships, terminology, ownership, invariants and lifecycle.
4. **Rules and behaviour** — triggers, preconditions, calculations, state transitions, outputs, exceptions, boundary conditions and worked examples where useful.
5. **Contracts and interfaces** — APIs, events, schemas, persistence, integration, identity, authorisation and compatibility obligations.
6. **Data requirements** — authority, provenance, precision, effective dating, immutability, retention, privacy and audit evidence.
7. **Failure and recovery** — validation failures, retries, idempotency, concurrency, reversals, reconciliation, recovery and operational handling.
8. **Security and controls** — actors, permissions, delegation, separation of duties, audit attribution and abuse or misuse cases.
9. **Verification** — observable pass conditions, test obligations, traceability and required evidence.
10. **Dependencies and change control** — standards, ADRs, related specifications, assumptions, exclusions and revision history.

A requirement MUST be testable or objectively reviewable. Where a requirement depends on jurisdiction, entity type, reporting framework, configuration, date or another condition, state that condition explicitly.

## 5. Domain and regulatory requirements

For specifications governed by legislation, accounting standards, safety rules or other external obligations:

- Translate each applicable authoritative source into explicit system requirements.
- Identify the jurisdiction, reporting or operating profile, effective date and applicability conditions.
- Specify required behaviour and outcomes, not just a list of standard names.
- Define the system boundary. A specialist module may own a calculation or operational record while a shared platform owns posting, presentation, consolidation or audit integration.
- Preserve the full applicable requirement even when Entry does not yet implement it.
- Distinguish a deliberate product-scope exclusion from a capability that is merely missing.
- Link each material requirement to its source and to its verification obligation.

A standards inventory or conformance checklist is not, by itself, a complete domain specification.

## 6. Implementation and conformance records

Maintain implementation status outside normative requirement text, in a linked conformance matrix or implementation audit.

For each requirement, record as applicable:

- Requirement ID and concise requirement statement.
- Implementation status: `NOT ASSESSED`, `NOT IMPLEMENTED`, `PARTIAL`, `IMPLEMENTED — UNVERIFIED`, or `VERIFIED`.
- Exact implementation paths and components.
- Known gaps and limitations.
- Verification method, test names, execution result and tested commit.
- Evidence links and review date.
- Owning issue or approved disposition.

Use `VERIFIED` only when the requirement's stated verification conditions pass and the evidence is retained. A matching function name, passing unit test, balanced journal or successful API response does not prove a broader business or regulatory requirement unless the verification scope actually covers it.

## 7. Required author and reviewer workflow

Before writing or changing a specification:

1. Read this standard and the relevant subject-specific specification standard.
2. Identify the authoritative external sources, ADRs, parent specifications and domain boundaries.
3. Inspect existing specifications and decisions for overlap or conflict.
4. Define the target contract independently of current implementation.
5. Inspect implementation separately to establish the conformance baseline.
6. Write or revise normative requirements without weakening them to match existing code.
7. Create or update the traceability and conformance records.
8. Identify delivery gaps and link them to existing work or create appropriately scoped work items after duplicate and ownership checks.
9. Review the complete document for internal consistency, testability, traceability and clear separation of normative requirements from implementation status.

A reviewer MUST reject a specification change that silently converts an implementation limitation into a requirement or scope exclusion.

## 8. Document-type standards and precedence

This standard defines the shared meaning and authority of specifications. It does not replace subject-specific standards.

- Module specifications MUST also follow the [Entry.ERP Module Specification Standard](module-specification-standard.md). That standard requires complete, fully featured target contracts, including capabilities not yet implemented.
- Architecture specifications MUST define the target architecture and its contracts. ADRs record material decisions and rationale.
- API, event, security, data, UX and domain specifications MUST also follow any applicable specialised standards.
- If a specialised standard adds detail, apply both. If two normative documents conflict, record the conflict and resolve it explicitly. Do not infer precedence from implementation convenience.

## 9. Change history

| Date | Change |
| :--- | :--- |
| 2027-01-03 | Initial standard. Establishes specification authority, normative requirements, implementation separation, conformance evidence and author/reviewer workflow. |
