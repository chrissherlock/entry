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

## Purpose / problem
<!-- Observable problem, expected vs actual behaviour, affected users/systems and impact. Include reproduction if known. -->

## Desired outcome
<!-- State the observable outcome that will be true when this issue is complete. -->

## Scope
### Included
- 

### Excluded
- 

## Parent / hierarchy
- **Parent:** None / linked parent issue
- **Issue role:** Standalone / Parent / Child
- **Why this shape:** 

<!-- Existing-issue fixing follows the parent-first, depth-first workflow in the standard. -->

## Acceptance criteria
<!-- Testable outcome gates. For substantial work, put the live completion meter at the top of this section and use stable hierarchical group/sub-gate IDs. -->
- [ ] **AC-01 —** 
  - [ ] AC-01.1 — 
- [ ] **AC-02 —** 
  - [ ] AC-02.1 — 

## Current status
- **Overall:** Not started / In progress / Implemented—unverified / Verified / Blocked
- **Implementation:** 
- **Verification:** 
- **Current blocker:** None / 
- **Next action:** 

## Work plan / next actions
1. 

<!-- Include this section only on a parent/umbrella issue that has children. Omit it entirely otherwise. -->
## Child issue register
| Child | Deliverable | Depends on | Status | Complete |
|---|---|---|---|---|
| [ ] [#N — Child issue title](URL) | [Independent deliverable] | [Prerequisites] | [Live GitHub state and evidence] | [ ] |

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

<!-- Acceptance-criteria readability: keep each gate concise and independently testable. Put shared dependencies and ownership boundaries once beneath the parent acceptance group. Use a short bulleted list grouped by workstream, linking each related issue once; do not repeat long linked issue-title chains in every sub-gate. Preserve every dependency, exclusion and acceptance obligation when simplifying wording. See section 14 of the canonical issue standard. -->

### Completion meter (substantial issues)
<!-- Include this contract in acceptance criteria and the maintained dashboard. Count only VERIFIED granular execution gates with recorded evidence. Show verified/total, one-decimal percentage, a 20-cell Unicode meter and per-AC-group verified/total. Recalculate the denominator after gate changes. Exclude only explicitly approved N/A gates and reporting-governance gates that define the meter itself. -->
- [ ] **AC-XX — Completion reporting:** Evidence-based overall and per-group progress is accurate and synchronized with the gate table; reporting-governance gates are excluded from their own calculation.
