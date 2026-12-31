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
| Depends on | [Active blocking prerequisites, or None] |
| Resolved prerequisites | [Completed prerequisites, or None] |
| Related work | [Non-blocking related issues, or None] |

> Follow the [GitHub Issue Tracking & AI Work Execution Standard](../../devdocs/development/issue-tracking-and-ai-workflow.md). This table must remain the first content in the issue body. Do not add a Metadata heading or a third table column. Remove metadata rows only when genuinely inapplicable; Parent is mandatory for child issues.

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

<!-- Existing-issue fixing follows the parent-first, depth-first workflow in the standard. -->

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
    7. **Execution classification:** [SEQUENTIAL / PARALLEL / PARALLEL — COORDINATED / INTEGRATION]
    8. **Parallel group:** [Stable group ID such as PG-01, or None]
    9. **Conflict surface / coordination:** [Exact shared files/interfaces/schemas/fixtures/docs and isolation or ownership plan, or None]
- [ ] **AC-02 — [Outcome group]**
  - [ ] AC-02.1 — [One independently testable behaviour]
    1. **Objective:** [Observable result or invariant.]
    2. **Bounded scope:** [Included work and relevant exclusions/ownership boundary.]
    3. **Dependencies:** [Blocking prerequisite(s), or None.]
    4. **Verification:** [Checks and explicit pass/fail conditions.]
    5. **Required evidence:** [Exact results and artefacts to retain.]
    6. **Required documentation updates:** [Exact canonical document(s) and expected change, or None — reason.]
    7. **Execution classification:** [SEQUENTIAL / PARALLEL / PARALLEL — COORDINATED / INTEGRATION]
    8. **Parallel group:** [Stable group ID such as PG-01, or None]
    9. **Conflict surface / coordination:** [Exact shared files/interfaces/schemas/fixtures/docs and isolation or ownership plan, or None]

## Acceptance execution order
<!-- Model granular gates as a dependency DAG. Show direct prerequisite edges, execution waves/parallel groups, conflict surfaces, coordination controls and integration barriers. Do not infer dependencies from numbering. -->
<!-- Every gate includes Dependencies plus Execution classification, Parallel group and Conflict surface / coordination. PARALLEL means no dependency path and disjoint mutable surfaces. PARALLEL — COORDINATED requires explicit ownership/isolation controls. INTEGRATION waits for all named upstream gates. -->
<!-- Controlled cadence applies per lane: complete one gate, run focused tests, update/re-fetch issue evidence, report, submit for CI, and advance in that lane only after exact-head CI passes. Separate authorised parallel lanes may progress concurrently on isolated branches/worktrees. On failure or flakiness, stop the affected lane and assess whether dependent/shared lanes are invalidated. -->
| Lane / wave | Gates | Direct prerequisites | Classification / parallel group | Conflict surface and coordination | Acceptance barrier |
|---|---|---|---|---|---|
| [Wave / lane] | [Gate IDs] | [Direct prerequisite AC IDs or None] | [Classification / parallel-group ID] | [Exact conflict surface and coordination controls, or None] | [Required acceptance barrier] |
| [Wave / lane] | [Gate IDs] | [Direct prerequisite AC IDs or None] | [Classification / parallel-group ID] | [Exact conflict surface and coordination controls, or None] | [Required acceptance barrier] |
| [Integration barrier] | [Integration gate IDs] | [All required upstream AC IDs] | [INTEGRATION / None] | [Integration owner and combined verification] | [All upstream gates VERIFIED] |

1. Execute only gates whose direct prerequisites are VERIFIED with required evidence.
2. Run declared PARALLEL groups concurrently only with explicit user authorisation and the stated conflict controls.
3. Keep one granular gate per lane and assess every gate independently.
4. Start INTEGRATION gates only after all named upstream gates pass.
5. Keep the next action anchored to the earliest incomplete eligible lane.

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
| Gate | Current status | Exact evidence / remaining action |
|---|---|---|
| AC-01.1 — [Gate] | [VERIFIED / IMPLEMENTED—UNVERIFIED / VERIFICATION PENDING / BLOCKED / NOT STARTED] | [Commit, command/workflow, run URL, result, limitations or next action] |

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
