---
name: github-issue-triage
description: Token-efficient GitHub issue triage, scope classification, dynamic wave scheduling, batched execution, and obsolete label archiving for Entry.ERP.
---

# GitHub Issue Triage & Wave Execution (`Entry.ERP`)

Use this skill whenever the user asks to triage GitHub issues, organize or schedule execution waves, work through open GitHub issues, or clean up/archive repository labels.

## Core Token-Efficiency Rules
1. **Query open state only:** Fetch `gh issue list --state open --limit 200 --json number,title,body,labels`. Never re-scan or re-triage closed issues unless explicitly asked.
2. **Skip already-triaged issues:** If an open issue already has a valid `scope:*` label, `priority:P*` label, `wave:*` label, and a `**Scope:** ... | **Priority:** ... | **Wave:** ... | **Depends on:** ...` header, do not rewrite it unless its dependencies or scope changed.
3. **Co-located batching:** Group issues touching the same files or subsystem into a single execution pass so files are read once and tested together.
4. **Targeted reads & tests:** Use `rg` and targeted line ranges rather than dumping full files. Run only the specific `node --test <file>` suites affected by the active wave.
5. **Concise reporting:** After triage or wave execution, output a compact summary table of actions taken, modified files, test results, and the next unblocked wave.

---

## Taxonomy: Issue Scope, Priority & Waves

### Scope Labels (Exactly One per Issue)
- `scope:module:books` — Confined to `Entry.Books` (`erp.books` ledger, accounts, periods, posting rules, reports).
- `scope:module:leasing` — Confined to `erp.leasing` (commercial contracts, schedules, novated packaging).
- `scope:module:tutorials` — Confined to interactive tutorials, `.tutorial` playback, or tutorial UI chrome.
- `scope:module:<name>` — Confined to any other single ERP module (e.g., `loans`, `stock`, `pay`, `catalog`).
- `scope:cross-cutting` — Spans two or more modules or integration seams (e.g., `erp.leasing` <-> `Entry.Books` ledger events/outbox, or merging `Entry.Lease` into `erp.leasing`).
- `scope:global` — Affects the shared ERP shell, navigation, auth/RBAC/audit framework, system settings, or repo-wide conventions/docs.

### Priority Labels (Exactly One per Issue)
- `priority:P0` — Blocking defect, ledger/control-account integrity flaw, security/ownership bypass, or foundational schema/API prerequisite.
- `priority:P1` — Core workflow gap, data-validation bug, missing mutation audit trail, or major UX defect.
- `priority:P2` — Visual polish, tutorial playback detail, draft preview convenience, or documentation/code hygiene.

### Wave Labels (Sequenced Execution Order)
- `wave:1` — Unblocked `P0` core ledger integrity, security guards, and foundational plumbing, batched by shared files.
- `wave:2` — Cross-module integration, module merges, and core workflow fixes unblocked by Wave 1.
- `wave:3` — Single-module UX improvements, input validation, and mutation audit trails unblocked by Wave 2.
- `wave:4` — `P2` polish, tutorial refinements, draft previews, and documentation/hygiene.
- *(If an active wave completes and new issues arrive later, number subsequent waves sequentially or re-index remaining open issues into `wave:1`..`wave:N`.)*

---

## Workflow A: Ongoing Wave Triage & Scheduling

When asked to triage issues or generate/refresh waves:

1. **Fetch current state:**
   - Run `gh label list --limit 200 --json name,description,color` and ensure the standard `scope:*`, `priority:P0/P1/P2`, and `wave:1`–`wave:4` (or active `wave:<N>`) labels exist (create any missing ones cleanly).
   - Run `gh issue list --state open --limit 200 --json number,title,body,labels`.
2. **Classify & Score:**
   - Assign `scope:*` and `priority:P*` based on the taxonomy above.
   - Build a dependency DAG from explicit `Depends on #N` / `Blocks #N` links and technical prerequisites (e.g., `Entry.Books` posting-rule/control-account fixes must precede `erp.leasing` ledger-sync fixes; module merges must precede module UI refactors).
3. **Group into Sequential Waves:**
   - Assign `wave:1` through `wave:4` (or `wave:<N>`) according to the definitions above and dependency order.
4. **Write the issue title:** Apply [§2.5 of the canonical issue-tracking standard](../../../devdocs/development/issue-tracking-and-ai-workflow.md#25-issue-title-standard). Use a concise, standalone, outcome-oriented title naming the affected subject and important boundary. Prefer an action verb, use sentence case, generally aim for 8–16 words, and do not encode priority, scope, impact, urgency, wave, status or parent/child hierarchy. Inspect the actual scope and acceptance criteria before renaming; preserve agreed scope.
5. **Annotate GitHub Issues:**
   - Apply `scope:*`, `priority:P*`, and `wave:<N>` labels via `gh issue edit`.
   - Begin every issue body with the canonical two-column metadata table headed `Issue attribute` / `Details`; it must be the first rendered content, with no title, heading, prose or status element before it. Do not use a third column, a separate Metadata heading or the legacy inline metadata line.
   - Immediately after the table, use the exact section order defined in [§3 of the canonical issue-tracking standard](../../../devdocs/development/issue-tracking-and-ai-workflow.md#3-canonical-issue-body-structure) and the [structured issue template](../../../.github/ISSUE_TEMPLATE/structured-work-item.md). Do not reorder applicable sections; omit only genuinely inapplicable sections.
   - Include applicable Issue type, Scope, Impact, Urgency, Priority, Wave, Parent, Depends on, Resolved prerequisites and Related work rows. Parent is mandatory for every child/nested issue.
   - Parent describes hierarchy/ownership; Depends on describes active blocking prerequisites. Do not conflate them. Resolved prerequisites are complete; Related work is separately owned and non-blocking.
   - **Early complete child-issues checklist (mandatory when descendants exist):** Immediately after `## Scope` and before `## Parent / hierarchy`, every parent issue must include `## Child issues`. List all direct children and every deeper descendant in one nested GitHub task list, with a linked issue and checkbox for each; indent each descendant beneath its immediate parent. Check an item only when the linked issue is closed and its immediate parent has reviewed and accepted its deliverable. A merged PR, passing CI, progress percentage or closure without parent acceptance is not enough. Reconcile the checklist in every ancestor when issues are created, closed, reopened, reparented or accepted. Omit the section when no children exist.
   - Omit genuinely inapplicable metadata rows; preserve the table when closing the issue.
6. **Present Wave Plan:**

   - Output a compact Markdown table listing **Wave**, **Issue #**, **Scope**, **Priority**, **Depends On**, and **Target Files**, then ask the user whether to execute Wave 1.

---

## Whole-issue readability and structure review (mandatory)

- **Issue/PR reference density:** Limit each sentence to at most **two distinct issue and/or pull-request references**. When three or more are required, use a short introductory sentence and a grouped bulleted or numbered list instead. Preserve all links and explain each item's relationship; do not pack references into comma-, semicolon-, slash- or parenthesis-separated prose.

Before **every** GitHub issue-body update, fetch and review the complete live issue—not just the targeted paragraph or section. Check canonical metadata placement and section order, heading hierarchy, paragraph length, list grouping/indentation, table width and purpose, descriptive links, consistent terminology, and consistency between acceptance criteria, checkboxes, progress, status, dependencies, child issues, PRs and evidence.

If any part is difficult to scan, overly dense, repetitive, malformed or structurally inconsistent, fix it in the same update. Break multi-topic paragraphs into short paragraphs or grouped bullets; replace wide prose-heavy tables with topic headings and lists; separate current status/evidence from historical notes; and remove duplication without losing requirements. Keep compact tables where they genuinely improve comparison. Preserve scope, ownership, acceptance IDs, dependencies, links, decisions and evidence. Do not silently weaken criteria, alter status or perform cosmetic churn on already-readable content.

After saving, re-fetch and inspect the entire issue from top to bottom. Confirm the requested edit and the structural/readability repair are present, Markdown renders coherently, all information is preserved, and no sections contradict each other. This applies to every progress, evidence, dependency, checklist, PR-register and closure update—not only initial issue cleanup.

## Workflow B: Executing a Wave

When asked to fix/execute a wave (e.g., *"Execute Wave 1"*) or work on any single issue:

0. **Mandatory pre-work full-standard & full-read gate (hard stop before code/docs):** Before writing any code, tests, or docs for an issue, read the **entire** live issue end-to-end (metadata, `Purpose / problem`, `Desired outcome`, `Scope`, `Documentation impact`, every `AC-XX` / `AC-XX.Y` six-part gate, `Technical / domain explanation`, `Evidence`, `Update log`, and all issue comments) so every requirement, edge case, constraint, and exclusion in the issue is explicitly accounted for — never skim just the title or summary. Audit the issue against `.github/ISSUE_TEMPLATE/structured-work-item.md` (canonical 2-column metadata table first, all canonical sections in exact order, canonical Markdown tables for `PR / commit register`, `Evidence / verification`, and `Update log`, two-level six-part ACs with independently testable behaviours decomposed, 20-cell Unicode progress bar, `priority:*`/`scope:*`/`wave:*`/`impact:*`/`urgency:*` labels, parent `## Child issues` reconciliation, and native GitHub `blocked_by` relationships). Upgrade and save the issue on GitHub and re-fetch to confirm 100% compliance **before** starting any implementation work.
1. Filter open issues with label `wave:<N>` and verify all `Depends on` issues are closed (warn and skip any blocked issue).
2. Group the wave's issues by shared files/modules and read each target file once.
3. Implement clean, minimal, idiomatic fixes across the batch.
4. Add or update focused tests covering every bug fix and acceptance criterion.
5. **Verify in the environment actually available to this agent.** First establish whether this session has a suitable repository execution environment. If it does, run the relevant `node --test` suites and inspect `git status` / `git diff --stat` directly. GitHub read/write access alone is not execution access. If execution is unavailable here but requires the user's local checkout, request only that execution: provide the exact branch/commit, minimal command, reason the local environment matters, and the output to return. Do not ask the user to inspect or edit files that the agent can access through repository tools. Mark the gate unverified until actual results are received and assessed. If a suitable agent execution environment exists, do not delegate merely for convenience.
6. Commit each bug fix individually with a structured commit message explaining **True Issue / Root Cause**, **Fix**, and **Tests & Verification** (tests written + results), per `AGENTS.md` §4.
7. **Follow the gate-by-gate update and resolution loop (mandatory):** Before changing code or docs on an issue, upgrade the issue to the full canonical standard and save it on GitHub. Work strictly through each acceptance criterion (`AC-XX`) and granular sub-gate (`AC-XX.Y`) in the authored `## Acceptance execution order` (or the explicit traversal order requested by the user). Immediately after each gate is verified with execution evidence—and **before** starting the next gate—update the GitHub issue body in place: tick `- [x]` on verified sub-gates (and parent groups once accepted) with inline evidence notes, recalculate `## Live granular acceptance-gate progress` (count, percentage, 20-cell Unicode bar in backticks, accepted groups, per-group counts, per-gate rows, update history), and refresh `## Current status`, `## Work plan / next actions`, `## PR / commit register`, `## Evidence / verification`, and `## Update log`. Do not create a separate progress comment. Never close an issue while a linked or follow-up PR is open or failing CI, or while any verified gate has an unchecked box.
8. **Prepare the consolidated issue wrap-up with a proper completion reason before closing.** Update the issue body itself with exactly one clearly titled `## Closure summary — YYYY-MM-DD` section (or update the existing closure section rather than adding a duplicate). This is mandatory; a closure comment alone is not sufficient. The summary must explain the actual fix in enough detail that a reader understands the before-state, what changed, where it changed, the resulting behaviour and how that resolves the root cause, without opening every PR. Use the seven descriptive subsections and concrete-detail requirements in §10.1 of the canonical issue standard. **Do not number the subsection headings or prefix them with ordinal numbers.** Use this exact order:
   - **Disposition, completion reason, and completed scope:** an explicit **Completion reason** (`Completed — all acceptance criteria met`, `Completed with approved scope exclusions`, `Not planned / wontfix — [approved reason]`, `Superseded by #N`, or `Duplicate of #N`), the matching GitHub close state (`completed` vs `not_planned`), why that reason is justified by evidence or explicit approval, what acceptance criteria/in-scope work were satisfied, and the final acceptance/progress count where one is maintained.
   - **True issue / root cause:** the actual underlying problem and relevant boundary conditions.
   - **What was delivered (the fix):** concrete implementation, documentation, test and operational changes, with important files/components and the resulting before/after behaviour.
   - **What was tested / verification evidence:** exact test/CI commands or workflow runs, platform/environment, results, and the commit SHA(s) actually verified. Distinguish local, CI, and platform-specific evidence; do not imply broader coverage than was demonstrated.
   - **Merged PRs and dependencies:** relevant merged PRs/commits and accepted prerequisite/child issues, with clear ownership.
   - **Deferred/excluded work, residual risks and follow-ups:** explicitly identify unchecked criteria, limitations, residual risks, and follow-up issue numbers/links. State why these do not prevent closure of the present issue's defined scope. Never silently mark deferred work complete.
   - **Final state:** no remaining work owned by this issue, or a precise explanation of any intentionally retained follow-up.
   Reconcile the current-status, work-plan, acceptance, child-issue and PR/commit-register sections so they do not contradict the closure summary. Preserve older progress notes only when clearly historical.
9. **Close the issue with a structured closure comment** (`gh issue close <num> --reason completed|not_planned --comment "..."`) that points to the consolidated closure section and states **Completion reason** (matching the GitHub close state), **True Issue / Root Cause**, **What Was Fixed**, **What Was Tested**, and exact **Commit(s)** SHA(s). The comment supplements the issue-body wrap-up; it does not replace it.
10. **Immediately tick the child in its parent's `## Child issues` checklist (mandatory before moving on):** Immediately after closing a child issue and accepting its deliverable, go to its immediate parent issue (if it has one) and edit the parent's `## Child issues` section on GitHub to tick `- [x]` on that child (and reconcile any ancestor trees that list it). A parent comment alone is not sufficient; do not start any sibling or next issue until the parent's checklist is updated and verified on GitHub. Then report the updated status of the next wave.

---

## Workflow C: Archiving / Cleaning Up Obsolete Labels

When asked to audit or archive unused/stale GitHub labels:

1. List all labels via `gh label list --limit 200 --json name,description,color` and inspect usage across open and closed issues (`gh issue list --state all --limit 500 --json number,state,labels`).
2. Categorize labels that are:
   - **Duplicates / Casing variants** (e.g., `ui` vs `UI`)
   - **Superseded by the new taxonomy** (e.g., old ad-hoc wave or module tags)
   - **Zero-usage / retired tags**
3. Present a dry-run table showing **Label**, **Open Issues**, **Closed Issues**, and **Proposed Action** (`Migrate to <replacement> & delete`, `Delete unused`, or `Rename to archived/<name>`), and wait for explicit user confirmation before mutating or deleting labels.


## Six-part acceptance-criterion authoring (mandatory)

When creating, triaging, restructuring or maintaining an issue, write every independently actionable acceptance criterion and granular sub-gate with these six numbered points, in this exact order:

1. **Objective** — the observable outcome or invariant.
2. **Bounded scope** — what this criterion includes and excludes, including ownership boundaries where needed.
3. **Dependencies** — genuine blocking prerequisites only; write `None` when there are none.
4. **Verification** — the checks and explicit pass/fail conditions that demonstrate the outcome.
5. **Required evidence** — the results and artefacts that must be recorded to substantiate acceptance.
6. **Required documentation updates** — exact canonical documents to create/update and the expected substantive change, or `None — [reason]` when no documentation change is warranted. Never write only “update docs as needed”.

Every issue must also contain `## Documentation impact and required updates` immediately before `## Acceptance criteria`. Inventory affected canonical documents, intended updates and the owning workstream there. Material documentation deliverables that can be reviewed or verified independently need their own granular acceptance gate; minor inseparable edits belong in the relevant implementation gate's sixth point. Keep all six points concise and criterion-specific. If one genuinely does not apply, retain it and explain `None — [reason]`. Do not conflate verification methods with retained evidence. Parent/group criteria that are independently accepted outcomes use the same structure; non-acceptance organizational headings do not. Shared constraints or dependency lists may be stated once under the parent group and referenced by AC ID, but every granular criterion still has all six points and its own assessable pass condition. Preserve stable AC IDs, scope, exclusions, dependencies and existing evidence when normalizing older issues. If the acceptance contract changes, update the issue's `## Live granular acceptance-gate progress` section in the same work session. The canonical definitions and examples are in [section 4 and section 14 of the issue-tracking standard](../../../devdocs/development/issue-tracking-and-ai-workflow.md#4-acceptance-criteria-design).

The six points are mandatory, not a maximum. Add further numbered or clearly labelled points whenever necessary. Keep all six standard points, in order, and do not force material detail into an unsuitable heading or omit it to preserve a six-point limit. Clarity, completeness and testability take precedence over a fixed point count.

## Acceptance gateway: group and granular checkboxes (mandatory)

Every issue with hierarchical acceptance criteria must expose **two distinct acceptance checkbox levels** in the issue body:

1. **Acceptance-group checkbox** (for example `- [ ] **AC-01 — Durable cleanup contract**`): the parent outcome gate. Check it only after every required in-scope granular sub-gate beneath it is VERIFIED with evidence and the group outcome has been reviewed and accepted.
2. **Granular sub-gate checkboxes** (for example `- [ ] AC-01.1 — Persist the immutable target manifest`): individually executable/verifiable requirements. Check each only when its own acceptance condition has passed and its required evidence is recorded.

These are acceptance gates, **not child-issue status checkboxes**. Keep child issue state in the early `## Child issues` checklist, derived from live GitHub state and immediate-parent deliverable acceptance. A closed child does not automatically pass a sub-gate or its parent acceptance group; a merged PR, authored code/test, source review alone, or implementation without required execution does not count as VERIFIED.

For substantial issues, maintain exactly one `## Live granular acceptance-gate progress` section in the main issue description, immediately after Acceptance execution order and before Current status. The issue body owns both stable AC group/sub-gate IDs, wording and acceptance conditions, and the live section's mutable status/evidence dashboard. The section records every sub-gate's live status, exact evidence, blockers, deferred/approved-N/A disposition, overall meter and per-group counts. Use statuses such as NOT STARTED, IN PROGRESS, IMPLEMENTED / UNVERIFIED, VERIFICATION PENDING, BLOCKED and VERIFIED. Only VERIFIED execution gates with their required evidence count in the numerator. Recalculate the denominator after additions, splits, merges or approved retirement; exclude reporting-governance gates from their own meter. A group checkbox remains unchecked until all required sub-gates are VERIFIED and the group outcome is accepted. Update Acceptance criteria and the in-description progress section together whenever the acceptance contract or evidence changes; do not create a separate progress comment or duplicate dashboard.




### Acceptance execution order (mandatory)

Execute each issue's acceptance contract sequentially, in the order authored in its Acceptance criteria section:

1. Begin at the earliest acceptance group and work through its granular gates in listed order.
2. Do not jump to a later group because it appears higher priority, easier, more visible or more immediately implementable. Priority is not permission to bypass foundational acceptance work.
3. Batch consecutive gates when coherent, but preserve their logical order and record independent evidence for each gate.
4. Advance only after all required granular gates in the current group are VERIFIED with execution evidence and the group outcome has been reviewed and accepted.
5. Keep the next action anchored to the earliest incomplete, unblocked gate. If blocked, record the actual prerequisite, evidence, owner and next action; do not silently skip it.
6. Permit out-of-sequence work only when it is demonstrably necessary to remove a blocker or satisfy an explicitly declared independent prerequisite. Explain the exception in the live progress section, keep it bounded, and return to the earliest incomplete gate as soon as possible.
7. If acceptance order conflicts with technical dependencies, propose an explicit correction and update Acceptance criteria and live progress together; never silently reorder the contract.
8. Record already-implemented later work as ahead of sequence. Do not count it as accepted until the ordered progression reaches it and its evidence is reviewed.

A safety or data-integrity concern may require a bounded containment action before the normal sequence continues. Record the reason and resume at the earliest incomplete gate. The live progress dashboard must make the current execution position and approved exceptions clear.

### One-gate execution and user reporting loop (mandatory)

For every authorised issue progression, execute one granular acceptance gate at a time:

1. Complete one granular gate.
2. Update the GitHub issue body and live progress evidence. Mark it VERIFIED and check its box only after all required evidence, including required CI, has passed; otherwise record VERIFICATION PENDING and leave it unchecked.
3. Pause and report the exact change, tests actually executed, results, commit/PR and CI state, limitations and outstanding evidence.
4. Continue to the next authorised gate after the report when the user's instruction already authorises continued progression; do not wait for a new prompt solely because a report was sent.

Do not combine multiple granular gates into one unreported implementation cycle. Re-fetch and review the whole issue after every issue-body update. Keep the issue body—not a comment—as the durable progress record.

### CI-aware progression (mandatory)

While required CI runs, prepare the next gate through read-only inspection, dependency analysis, test review and verification planning. By default, do not implement a dependent next gate until the current gate's required CI passes. A later gate may be implemented ahead only if its independence is demonstrated and it is isolated on a separate branch/worktree without changing the exact commit under test. Do not merge or count such work as accepted until prerequisites pass; reconcile it and rerun required checks on the combined final head. On failure, stop dependent progression, diagnose and repair the earliest affected gate, update issue evidence, and rerun required checks. Optimise elapsed time without stacking unverified dependencies or weakening evidence.

### Execution-ready acceptance gates and efficient verification (mandatory)

When creating, restructuring or executing acceptance criteria:
- Each granular gate must state its objective, bounded scope, dependencies, verification method and required evidence. Shared details may be stated once at the parent group.
- **Mandatory acceptance-criterion decomposition:** one independently testable behaviour per criterion/sub-gate. If one behaviour can pass while another fails, or a partial pass can be reported, split them into separate checkboxes with stable IDs, pass conditions and evidence, even if they share implementation, ownership or a test run. Keep together only inseparable cases that establish one invariant/behaviour. Do not create per-file/per-function/per-assertion micro-gates. Batch execution for efficiency but assess each gate independently. Audit and split broad existing criteria before work, preserve traceable IDs and update execution order/progress together. Apply the canonical granularity rule in the issue-tracking standard.
- Before implementation, plan the inspection boundary, likely changes, existing and missing tests, dependencies, available execution capability and evidence required.
- Inspect coherent consecutive gates as a batch, identify coverage gaps together, and batch related implementation where safe. Preserve authored order and independent evidence/status for every gate.
- Prefer a single focused verification run for a coherent batch. Complete agent-accessible work before requesting user execution; hand off only genuinely unavailable local/platform/device execution.
- Keep implementation, review, execution and verification distinct. Authored code/tests and source review are not execution evidence.
- If gate wording or granularity changes, update Acceptance criteria and the live progress dashboard together. Follow the canonical issue standard's Execution-ready acceptance gates and efficient verification section.

### Acceptance-criteria checkbox synchronisation and closure gate (mandatory)

The Acceptance criteria checklist and live progress dashboard are separate views of the same acceptance contract. Keep them synchronised throughout execution, not merely at closure.

- Whenever gate evidence or disposition changes, update its AC checkbox and progress row in the same work session. Check a granular gate only when it is VERIFIED with required evidence. Check a group only when all required in-scope sub-gates are VERIFIED and the group outcome is reviewed and accepted.
- Before marking implementation complete or closing an issue, compare every group and granular checkbox against its progress row and evidence. Tick every verified and accepted criterion; leave incomplete, blocked, pending, deferred or unsupported criteria unchecked and explain their disposition. A VERIFIED row with an unchecked corresponding AC checkbox is a documentation defect that must be corrected.
- Do not infer acceptance from a merged PR, closed child issue, unrelated passing CI, progress percentage or closure status. Never tick deferred or excluded criteria as complete.
- Reconcile the separate Child issues checklist independently: check a child only when it is closed and its immediate parent has reviewed and accepted its deliverable. Do not confuse child-status checkboxes with AC checkboxes.
- Re-fetch the updated issue and inspect the final Markdown. Confirm the AC checkboxes, progress evidence, current status, closure summary and parent child checklist agree. If any mismatch remains, do not declare closure complete.

This gate applies to substantial issues with a progress dashboard and small issues without one. The progress table alone is never proof that the visible acceptance checklist has been maintained.
Before editing an issue, inspect whether it already has these two checkbox levels. Convert flat acceptance lists into stable hierarchical groups and granular sub-gates where the work warrants it, preserving valid criteria, IDs, evidence and scope. Do not manufacture or artificially subdivide gates to inflate progress.

---


### Mandatory visual completion bar

Every substantial issue's `## Live granular acceptance-gate progress` section in the issue description must show a **20-cell Unicode completion bar**, not only a numeric percentage or a textual count. Put the exact VERIFIED/eligible-total count and percentage to one decimal place immediately adjacent to the bar near the top of that section. Also show accepted groups/total groups and per-group verified/total counts.

Example (the bar must be recalculated from the live gate table; this is illustrative only):

```text
5 / 102 VERIFIED · 4.9%
`█░░░░░░░░░░░░░░░░░░░`
Accepted groups: 1 / 14
```

Use `█` for the completed proportion and `░` for the remainder. GitHub issue descriptions do not have a native graphical progress-bar component; the Unicode block bar is the required GitHub-renderable presentation. Do not substitute HTML/CSS, an image, an external widget, or a percentage without the bar. Recompute all figures whenever gate status or the eligible denominator changes. The bar is a summary only: it never replaces per-gate status/evidence or group acceptance rules.
## Scope control (mandatory)

All triage and wave-execution workflows are subordinate to the repository's [Agent Scope Control standard](../agent-scope-control/SKILL.md) and `AGENTS.md` §9.

- Triage only the scope the user requested. A request to execute an issue or wave authorises the defined issue scope, not every adjacent issue discovered during investigation.
- Before implementation, identify required deliverables, blocking dependencies, adjacent work and deferred work. Do not convert related work into dependencies unless it is technically necessary for acceptance.
- Execute and batch in-scope work autonomously. Fix only regressions caused by the change or defects genuinely blocking acceptance.
- Do not create follow-up issues, re-label unrelated issues, reorder waves, revise roadmaps, or update unrelated documentation without explicit approval.
- Security findings must be surfaced and handled safely, but their discovery alone does not authorise a broad security-documentation or remediation workstream. Pause if they make the current task unsafe or invalidate acceptance; otherwise record and report the finding within scope and seek approval for expansion.
- Once the issue's agreed acceptance criteria are verified and its required close-out is complete, stop. Do not automatically proceed to the next issue unless the user has authorised a multi-issue execution scope.
