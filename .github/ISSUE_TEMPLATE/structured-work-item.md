---
name: Structured work item
about: Track a bug, security finding, technical debt item, investigation or feature using the repository issue standard.
title: "[TYPE] Short outcome-oriented title"
labels: []
---

> Follow the [GitHub Issue Tracking & AI Work Execution Standard](../../devdocs/development/issue-tracking-and-ai-workflow.md). Remove sections that do not apply; do not leave boilerplate empty.

## Purpose / problem
<!-- Observable problem, expected vs actual behaviour, impact. Include reproduction if known. -->

## Desired outcome
<!-- State what will be true when this issue is complete. -->

## Scope
### Included
- 

### Excluded
- 

## Parent / hierarchy
- **Parent:** None / #N
- **Issue role:** Standalone / Parent / Child
- **Why this shape:** 

<!-- Existing-issue fixing follows the parent-first, depth-first workflow in the standard: assess/attempt parent-owned work first; create/reuse children only for independent remaining deliverables; resolve one child branch (descendants before siblings); after each child, update/reassess its parent, report, and wait for “continue” before the next sibling. Never auto-close a parent because children closed. If the active issue is large but cohesive and cannot be split into children, ask for: “Progress this issue by at least 8 acceptance gates.” -->

## Acceptance criteria
<!-- Testable outcome gates. Split implementation from verification where needed. -->
- [ ] **AC-01 —** 
  - Verification/evidence:
- [ ] **AC-02 —** 
  - Verification/evidence:

## Current status
- **Overall:** Not started / In progress / Implemented—unverified / Verified / Blocked
- **Implementation:** 
- **Verification:** 
- **Current blocker:** None / 
- **Next action:** 

## Work plan / next actions
1. 

## Child issue register
<!-- Parent issues only. Keep compact; do not duplicate child acceptance criteria. -->
| Child | Deliverable | Depends on | Status | Complete |
|---|---|---|---|---|
| — | No child issues; work remains cohesive in this issue. | — | — | — |

## PR / commit register
| PR / commit | Scope contributed | State / evidence |
|---|---|---|
| — | None yet | — |

## Related issues / dependencies
- **Blocks:** 
- **Blocked by / depends on:** 
- **Related to:** 
- **Duplicate / supersedes:** 

## Technical / domain explanation
- **Canonical document:** None / link
- **Key source paths / symbols:** 
- **Assumptions / decisions / open questions:** 
- **Primary sources:** 

## Evidence / verification
| Commit | Environment | Command / workflow | Result | Limitations |
|---|---|---|---|---|
| — | — | Not run | Not verified | — |

## Update log
| Date | Change / decision / evidence | Links |
|---|---|---|
| YYYY-MM-DD | Issue created | — |

<!-- Acceptance-criteria readability: keep each gate concise and independently testable. Put shared dependencies and ownership boundaries once beneath the parent acceptance group. Use a short bulleted list grouped by workstream, linking each related issue once; do not repeat long linked issue-title chains in every sub-gate. Preserve every dependency, exclusion and acceptance obligation when simplifying wording. See section 14 of the canonical issue standard. -->


### Completion meter (substantial issues)
<!-- Include this contract in acceptance criteria and the maintained dashboard. Count only VERIFIED granular execution gates with recorded evidence. Show verified/total, one-decimal percentage, a 20-cell Unicode meter and per-AC-group verified/total. Recalculate the denominator after gate changes. Exclude only explicitly approved N/A gates and reporting-governance gates that define the meter itself. -->
- [ ] **AC-XX — Completion reporting:** Evidence-based overall and per-group progress is accurate and synchronized with the gate table; reporting-governance gates are excluded from their own calculation.
