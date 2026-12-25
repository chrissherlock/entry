---
name: security-hardening
description: Mandatory application-wide security review, finding management, and synchronised maintenance of Entry's security hardening document suite.
---

# Entry Security Hardening & Assurance

Use this skill whenever auditing, implementing, reviewing, testing, or documenting a security-relevant part of Entry, including when a security issue is discovered incidentally during unrelated work.

## 1. Mandatory document-suite update rule

**Every time a security issue, weakness, vulnerability, security-relevant design flaw, or material assurance gap is found, update the relevant Entry security hardening document suite as part of the same work. This is mandatory, not optional follow-up documentation.**

Do not finish a security finding by only:
- mentioning it in chat or a review;
- opening/updating a GitHub issue;
- changing source code or tests;
- adding a note to a commit or PR.

The finding must be reflected in the durable security documentation before the work is considered complete.

### Required update sequence

1. **Identify the affected security domain and documents.** Start with the global programme:
   - `devdocs/security/security-hardening-program.md`
   - Then identify the relevant subsystem/design document(s), such as `devdocs/security/catalog-storage-hardening.md`.
2. **Update the global programme document** for every material finding:
   - add or update the security-surface inventory status and affected component/path;
   - add or update the risk/workstream register, including severity/priority and links to the tracking issue and PR;
   - update the roadmap, dependencies and audit coverage where affected;
   - record any new or changed threat, trust boundary, security invariant, architecture decision, limitation or residual risk;
   - record the date and concise change-log entry.
3. **Update the relevant subsystem document(s)** with the technical detail:
   - source paths, symbols and current line references where useful;
   - attacker/principal, preconditions, trust boundary and exploit/failure scenario;
   - impact and severity rationale;
   - existing controls and why they are insufficient;
   - proposed or implemented mitigation and architectural consequences;
   - regression tests, exact verification evidence and platform scope;
   - unresolved questions, dependencies and residual risk;
   - dated change-log entry.
4. **Update GitHub tracking.** Link the issue and PR from the documents and link the documents from the issue/PR. Reuse an existing issue when it already tracks the finding; do not create duplicates. Every issue create/update must follow `AGENTS.md` and §§3/5 of `devdocs/development/issue-tracking-and-ai-workflow.md`. For parent issues, place a bounded nested `## Child issues` task list immediately after `## Scope`: direct children plus at most four nested descendant levels (two spaces per level; maximum eight leading spaces). Every displayed row must be a linked task-list checkbox beneath its immediate parent. If a row at the cutoff has deeper descendants, retain its checkbox, append **contains descendants; see this issue**, and omit deeper rows from this ancestor's list; the linked issue carries its own bounded checklist. Never flatten hidden descendants into siblings or use tree glyphs/continuation lines. Check an item only when the issue is closed and its immediate parent has reviewed and accepted its deliverable. Synchronise visible trees and cutoff markers in affected ancestors; verify rendered GitHub checkboxes when available, since Markdown source alone is not proof. Do not duplicate child-status checkboxes in later sections.
5. **Keep status truthful.** Distinguish discovered, design proposed, implemented, locally tested, CI verified, platform verified and residual-risk states. Do not mark a control complete based on a proposed design, documentation-only change, issue closure, or unrelated green CI.
6. **Review document consistency.** Ensure the global inventory/register, subsystem document, issue and PR agree on scope, status, terminology and acceptance criteria.

If a new finding has no suitable subsystem document and its design or audit complexity warrants one, create a focused document under `devdocs/security/` and link it from the global programme. For a small isolated finding, a detailed global-register entry may be sufficient; record why no separate subsystem document is needed.

If a document is not yet present on the working branch, create it in the same change. Do not silently skip the update because the document has not yet been merged. If the global programme PR is still open on another branch, coordinate the change so it is not lost or overwritten; keep the document suite synchronised across branches/PRs.

## 2. Security finding quality

Every material finding must be evidence-based and include:

- affected component, source paths and relevant symbols;
- security property and trust boundary;
- attacker/principal, preconditions and attacker-controlled inputs;
- exploit path or concrete failure scenario;
- confidentiality, integrity and availability impact, including tenant/module reach;
- severity and rationale;
- existing mitigations and their limitations;
- remediation and dependencies;
- regression tests and exact verification commands/results;
- tracking issue/PR, status and residual risk.

Trace callers, data flows, fallback/error paths, retries and platform-specific branches. A helper's correctness does not establish that all callers use it safely.

## 3. Audit and verification discipline

- Treat unknown or uninspected areas as **Not yet audited**, never as safe.
- Separate implementation evidence from test evidence and platform assurance.
- Fail closed when security-critical inspection or authorisation is incomplete.
- Test adversarial boundaries, including malformed input, cross-tenant identifiers, missing permissions, unsafe filesystem objects, partial failure, replay and concurrency as relevant.
- Record the exact test command, environment/platform and result. Never claim a test ran unless it actually ran.
- Re-audit adjacent call paths after a fix.
- Check existing GitHub issues, PRs and security documents before creating new work.
- Do not overstate guarantees: explicitly document same-UID/privileged-actor assumptions, TOCTOU limits and other residual risks.

## 4. Security document suite

The canonical global index is `devdocs/security/security-hardening-program.md`. Subsystem documents live under `devdocs/security/` and must link back to the global programme and their owning issues.

At minimum, keep these elements synchronised:
- global security-surface inventory and audit status;
- global risk/workstream register and priority;
- threat model, assets, principals and trust boundaries;
- subsystem findings, architecture and control requirements;
- remediation roadmap and dependencies;
- architecture decisions, explicit limitations and residual risks;
- test/verification evidence and change logs.

When no new vulnerability is found but a review materially changes assurance, architecture, scope, or risk understanding, update the same document suite to reflect that change.

## 5. Completion gate

A security work item is not complete until:
- the code/design/test work is accurately described;
- all relevant global and subsystem security documents are updated;
- GitHub issue and PR links are cross-referenced;
- verification status and residual risk are truthful;
- the documents have been checked for consistency.

For an urgent vulnerability, remediation must not be delayed while writing lengthy prose. Record a concise durable finding and immediate status first, then complete the required document-suite updates in the same workstream before declaring it finished.
