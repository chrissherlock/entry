---
name: Structured work item
about: Track a bug, security finding, technical debt item, investigation or feature using the repository issue standard.
title: "Enforce <required outcome> in <affected subject>"
labels: []
---

| Issue attribute | Details |
|---|---|
| Issue type | [Bug / security / technical debt / feature / investigation] |
| Scope | [One canonical `scope:*` label and brief rationale] |
| Impact | [Critical / High / Moderate / Low and consequence] |
| Urgency | [Immediate / High / Normal / Low and time-sensitivity rationale] |
| Priority | [P0 / P1 / P2 and triage rationale] |
| Wave | [Execution wave and dependency/readiness rationale] |
| Parent | [None for top-level issue / linked parent issue and role] |
| Project | [GitHub Project name and link that tracks this issue] |
| Depends on | [Active blocking prerequisites, or None] |
| Resolved prerequisites | [Completed prerequisites, or None] |
| Related work | [Non-blocking related issues, or None] |

> Follow the [GitHub Issue Tracking & AI Work Execution Standard](../../devdocs/development/issue-tracking-and-ai-workflow.md). This table must remain the first content in the issue body. Do not add a Metadata heading or a third table column. Remove metadata rows only when genuinely inapplicable; Parent is mandatory for child issues and Project is mandatory for every issue. Add the issue to the GitHub Project listed in the Project row.

<!-- Readability rule: A sentence may reference at most two distinct issues and/or PRs. If three or more references are needed, introduce a grouped bulleted/numbered list instead. Preserve every link and relationship. -->
<!-- AI maintenance rule: Before every issue-body update, inspect the entire live issue for readability and canonical structure, not just the targeted passage. If any section is dense, repetitive, malformed, hard to scan or out of order, repair it in the same update (for example, split multi-topic prose, group bullets under descriptive headings, and replace wide prose-heavy tables with readable lists). Preserve scope, acceptance IDs, ownership, links, status and evidence. Re-fetch and review the complete issue after saving. See the mandatory whole-issue readability and structure review in the canonical issue-tracking standard and AGENTS.md. -->

## Purpose / problem
<!-- Observable problem, expected vs actual behaviour, affected users/systems and impact. Include reproduction if known. -->

## Desired outcome
<!-- State the observable outcome that will be true when this issue is complete. -->

## Scope
### Included
- 

### Excluded
- 

<!-- Include this section only when the issue has children. List every descendant and indent it beneath its immediate parent. A checkbox is checked only when that issue is closed and its immediate parent has reviewed and accepted its deliverable. -->
## Child issues
- [ ] [#N — Direct child issue title](URL)
  - [ ] [#M — Nested descendant title](URL)

## Parent / hierarchy
- **Parent:** None / linked parent issue
- **Issue role:** Standalone / Parent / Child
- **Why this shape:** 

## Documentation impact and required updates
- **Canonical documents to create/update:** [Exact repository paths or None — reason]
- **Expected substantive changes:** [What each document must say/define/illustrate, or None — reason]
- **Owning workstream:** [Issue/AC owner or None]

<!-- Mandatory issue-level inventory. List every affected canonical specification, ADR, API/event contract, operational/security guide, user manual, test inventory or plan. Do not write only “update docs as needed”. Every acceptance criterion also has point 6: Required documentation updates. -->

<!-- Existing-issue fixing follows the parent-first, dependency-aware workflow in the standard. Independent unblocked child issues/gates may proceed in parallel when safely isolated; serialize only genuine dependencies or shared-resource conflicts. -->

## Acceptance criteria
<!-- Stable outcome gates and pass conditions only. Put the live completion meter and changing status/evidence in the immediately following Live granular acceptance-gate progress section. -->
- [ ] **AC-01 — [Outcome group]**
  - [ ] AC-01.1 — [One independently testable behaviour]
    1. **Objective:** [Observable result or invariant.]
    2. **Bounded scope:** [Included work and relevant exclusions/ownership boundary.]
    3. **Dependencies:** [Blocking prerequisite(s), or None.]
    4. **Verification:** [Checks and explicit pass/fail conditions.]
    5. **Required evidence:** [Exact results and artefacts to retain.]
    6. **Required documentation updates:** [Exact canonical document(s) and expected change, or None — reason.]
- [ ] **AC-02 — [Outcome group]**
  - [ ] AC-02.1 — [One independently testable behaviour]
    1. **Objective:** [Observable result or invariant.]
    2. **Bounded scope:** [Included work and relevant exclusions/ownership boundary.]
    3. **Dependencies:** [Blocking prerequisite(s), or None.]
    4. **Verification:** [Checks and explicit pass/fail conditions.]
    5. **Required evidence:** [Exact results and artefacts to retain.]


## Acceptance execution order
<!-- Work acceptance groups and granular gates in their authored order (or the explicit traversal order requested by the user). Upgrade and save the issue before starting work. Update AC checkboxes, the live progress dashboard, and all live status/work-plan/PR/evidence/log sections immediately after each verified gate before continuing. Do not jump to later groups because they appear higher priority. Complete and verify the current group before advancing. Record genuine blockers and any justified exception; resume at the earliest incomplete gate. -->
<!-- Mandatory dependency-driven cadence: (1) map gate dependencies and shared-file/resource conflicts; (2) implement independent unblocked gates in bounded parallel lanes where safe, using separate branches/PRs where practical; (3) serialize genuine dependencies and unavoidable shared-resource conflicts; (4) run focused tests and record evidence independently for every gate; (5) update/re-fetch the issue as each gate's evidence becomes available; (6) run required CI concurrently for independent PRs, always against each exact current head; (7) re-run affected checks after rebases/merge-base changes; (8) integrate green lanes and run combined regression/accounting/compatibility/full-suite checks; (9) on failure/cancellation/flakiness, stop the affected lane and dependants while isolated lanes may continue. Do not impose a one-gate-at-a-time rule or combine independent acceptance outcomes. -->
1. Start with AC-01 and complete its granular gates in order.
2. Advance to the next group only after the current group is verified with evidence and accepted.
3. Keep the next action anchored to the earliest incomplete, unblocked gate.
4. Record any blocker or necessary out-of-sequence work and its reason; do not silently skip criteria.

<!-- Mandatory granularity: one independently testable behaviour per criterion/sub-gate. If one behaviour can pass while another fails, or partial acceptance is possible, split them into separate checkboxes with stable IDs, pass conditions and evidence—even when they share an implementation or test run. Keep together only inseparable cases of one invariant/behaviour. Never create per-file/per-test-assertion micro-gates. Batch implementation and test runs, but assess each gate independently. Audit and split broad existing criteria before work. Follow the canonical issue standard's Execution-ready acceptance gates and efficient verification section. -->

<!-- Closure gate: before marking complete/closing, reconcile every Acceptance criteria checkbox against verified progress evidence. Tick verified and accepted gates/groups; leave incomplete or deferred criteria unchecked with explanations. A VERIFIED progress row with an unchecked matching AC checkbox is a defect. Reconcile the parent Child issues checklist separately, then re-fetch and inspect the final issue Markdown. -->

## Live granular acceptance-gate progress
<!-- For substantial issues, this is the one live dashboard in the main issue description. Keep it immediately after Acceptance execution order and before Current status. Do not create a separate progress comment. Update this section in place. -->
**[VERIFIED] / [eligible total] · [percentage to one decimal place]**

`[20-cell Unicode completion bar]`

**Accepted groups:** [accepted groups] / [total groups]

| Group | Verified / eligible | Progress | Status |
|---|---:|---:|---|
| AC-01 — [Group outcome] | [n] / [n] | [percentage] | [ACCEPTED / IN PROGRESS / BLOCKED] |

### Gate evidence
Keep each evidence cell to one or two short sentences, normally no more than about 200 characters. Put full commands, inventories and details under the gate's Completed work and evidence item or in the Evidence / verification table.

| Gate | Current status | Exact evidence / remaining action |
|---|---|---|
| AC-01.1 — [Gate] | [VERIFIED / IMPLEMENTED—UNVERIFIED / VERIFICATION PENDING / BLOCKED / NOT STARTED] | [Concise result or next action. Put detail under the gate item] |

### Blockers and deferred dispositions
- [Named blocker, approved N/A/deferred decision, owner and next action; or None]

### Update history
- **YYYY-MM-DD:** [Material status/evidence/decision change]

## Current status
- **Overall:** Not started / In progress / Implemented—unverified / Verified / Blocked
- **Implementation:** 
- **Verification:** 
- **Current blocker:** None / 
- **Next action:** 

## Work plan / next actions
1. 

## PR / commit register
| PR / commit | Scope contributed | State / evidence |
|---|---|---|
| [PR / commit link] | [Contribution] | [Open / merged / superseded and evidence] |

## Related issues / dependencies
- **Blocks:** 
- **Blocked by / depends on:** 
- **Resolved prerequisites:** 
- **Related to:** 
- **Duplicate / supersedes:** 

## Technical / domain explanation
- **Canonical document:** None / link
- **Key source paths / symbols:** 
- **Ownership boundaries:** 
- **Assumptions / decisions / open questions:** 
- **Primary sources:** 

## Evidence / verification
| Commit | Environment | Command / workflow | Result | Limitations |
|---|---|---|---|---|
| [Exact SHA] | [Environment/platform] | [Exact command or workflow run] | [Pass/fail and result] | [Coverage limits or None] |

## Update log
| Date | Change / decision / evidence | Links |
|---|---|---|
| YYYY-MM-DD | Issue created / material update | — |

<!-- Every independently actionable criterion/sub-gate must use the six numbered points: Objective, Bounded scope, Dependencies, Verification, Required evidence, Required documentation updates. Keep each concise; use None — reason where inapplicable. Shared dependencies/ownership may be stated once under the parent group and referenced by AC ID, but retain all six points on every gate. See sections 4 and 14 of the canonical issue standard. -->\n<!-- The six points are mandatory, not a maximum. Add further numbered or clearly labelled points whenever needed to clarify requirements, constraints, expected behaviour, edge cases, sequencing, exclusions or ownership boundaries. Preserve all six standard points in order; clarity and completeness take priority over an exact six-point limit. -->


## Closure summary — YYYY-MM-DD
<!-- Mandatory before closing; use the seven descriptive, unnumbered subsections in §10.1 of the canonical standard, in the prescribed order. Do not number the subsection headings. The summary must explain the actual fix, not just list PRs or say all gates passed. Include concrete before/after behaviour, important source/migration/test/documentation paths, exact executed verification and commit SHAs, dependencies, exclusions/risks and final state. A closure comment alone is not sufficient. -->

### Disposition, completion reason, and completed scope
- **Completion reason:** [Completed — all acceptance criteria met | Completed with approved scope exclusions | Not planned / wontfix — reason | Superseded by #N | Duplicate of #N]
- **GitHub close state:** [completed | not_planned]
- **Rationale and completed scope:** [Why the completion reason is justified by evidence or explicit approval; exact acceptance criteria completed and final verified/eligible count.]

### True issue / root cause

### What was delivered (the fix)

### What was tested / verification evidence

### Merged PRs and dependencies

### Deferred/excluded work, residual risks and follow-ups

### Final state
