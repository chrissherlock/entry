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
3. **Write the issue title:** Apply [§2.5 of the canonical issue-tracking standard](../../../devdocs/development/issue-tracking-and-ai-workflow.md#25-issue-title-standard). Use a concise, standalone, outcome-oriented title that names the affected subject and important boundary. Prefer an action verb, use sentence case, and do not encode labels, priority, wave, status or parent/child hierarchy in the title. Inspect scope and acceptance criteria before renaming; preserve the agreed scope.
4. **Annotate GitHub Issues:**
   - Apply `scope:*`, `priority:P*`, and `wave:<N>` labels via `gh issue edit`.
   - Begin every issue body with the canonical two-column metadata table headed `Issue attribute` / `Details`; the table must be the first rendered content, with no title, heading, prose or status element before it. Do not use a third column or the legacy inline metadata line.
   - Immediately after the metadata table, use the exact section order defined in [§3 of the canonical issue-tracking standard](../../../devdocs/development/issue-tracking-and-ai-workflow.md#3-canonical-issue-body-structure) and the [structured issue template](../../../.github/ISSUE_TEMPLATE/structured-work-item.md). Do not reorder applicable sections; omit only sections that genuinely do not apply.
   - Include applicable Issue type, Scope, Impact, Urgency, Priority, Wave, Parent, Depends on, Resolved prerequisites and Related work rows. Parent is mandatory for every child/nested issue.

5. **Present Wave Plan:**
   - Output a compact Markdown table listing **Wave**, **Issue #**, **Scope**, **Priority**, **Depends On**, and **Target Files**, then ask the user whether to execute Wave 1.

---

## Workflow B: Executing a Wave

When asked to fix/execute a wave (e.g., *"Execute Wave 1"*):

1. Filter open issues with label `wave:<N>` and verify all `Depends on` issues are closed (warn and skip any blocked issue).
2. Group the wave's issues by shared files/modules and read each target file once.
3. Implement clean, minimal, idiomatic fixes across the batch.
4. Add or update focused tests covering every bug fix and acceptance criterion.
5. Run the relevant `node --test` suites and confirm clean `git status` / `git diff --stat`.
6. Commit each bug fix individually with a structured commit message explaining **True Issue / Root Cause**, **Fix**, and **Tests & Verification** (tests written + results), per `AGENTS.md` §4.
7. Close each completed issue (`gh issue close <num> --comment "..."`) with a structured closure comment explaining **True Issue / Root Cause**, **What Was Fixed**, **What Was Tested**, and the exact **Commit(s)** SHA(s) that did the work, then report the updated status of the next wave.

---

## Workflow C: Archiving / Cleaning Up Obsolete Labels

When asked to audit or archive unused/stale GitHub labels:

1. List all labels via `gh label list --limit 200 --json name,description,color` and inspect usage across open and closed issues (`gh issue list --state all --limit 500 --json number,state,labels`).
2. Categorize labels that are:
   - **Duplicates / Casing variants** (e.g., `ui` vs `UI`)
   - **Superseded by the new taxonomy** (e.g., old ad-hoc wave or module tags)
   - **Zero-usage / retired tags**
3. Present a dry-run table showing **Label**, **Open Issues**, **Closed Issues**, and **Proposed Action** (`Migrate to <replacement> & delete`, `Delete unused`, or `Rename to archived/<name>`), and wait for explicit user confirmation before mutating or deleting labels.


---

## Existing-issue fixing, recursive child handling and progression

When the user says **“Fix issue #N”**, first bring the active issue up to the current issue standard before implementation: organise acceptance criteria into stable hierarchical groups and granular sub-gates where warranted, add acceptance checkboxes, establish dependencies, separate implementation status from verification, and maintain one live progress dashboard for substantial work. Preserve valid IDs/evidence.

### Parent-first, depth-first resolution

1. **Assess the current parent first.** Inspect its ancestors, existing children, dependencies, linked PRs, acceptance criteria and current source.
2. **Try to resolve the parent-owned work directly before descending.** Implement and verify the coherent work that belongs directly to the parent. If that satisfies the parent's own acceptance outcome, update evidence/status, close only if closure criteria are met, report, and stop. Do not descend into child issues during this fixing pass merely because they exist; leave separately tracked child work for a later explicit continuation.
3. **If independent deliverables remain, reuse or create children.** Search existing open/closed issues for coverage and duplicates. Reuse suitable children; create new children only when section 2.3 of the canonical standard is met. Give each child its own acceptance gates and dependencies, then update the parent's child register and linked acceptance checklist in the same work session.
4. **Work one child branch at a time in dependency order.** Start with the first unblocked child and apply this same procedure recursively. Resolve that child's descendants before moving to its next sibling (depth-first).
5. **After each child is completed, update its immediate parent.** Review the child's deliverable against the parent's outcome, update the parent checkbox/register/dashboard only when accepted, report the result, and pause for the user's **“continue”**. On continuation, reassess the parent before deciding whether to complete it or start the next sibling/branch.
6. **On return, reassess and close upward only when justified.** The parent may now be directly completable; implement/verify its remaining integration work. Otherwise proceed to the next unblocked child after the user's continuation. Never auto-close a parent because its children are closed; parent-level integration/outcome gates must pass.
7. **Repeat up the hierarchy.** Once a parent is genuinely complete, return to its parent and apply the same reassessment. Keep every ancestor's child links, checkboxes and progress roll-up synchronized.

Existing children do not override the parent-first assessment. Distinguish required child deliverables from optional adjacent follow-up work. Do not process siblings in parallel or continue past the pause point unless the user explicitly requests an uninterrupted run. The gate standard applies independently to each parent and child. A progression instruction applies only to the named active issue, not automatically to all descendants.

### Large cohesive issues and explicit progression

Assess whether the active issue can be split into independently deliverable child issues. If it is very large but cohesive and cannot reasonably be split, explain this and ask the user to authorise batched execution with the exact prompt:

> **Progress this issue by at least 8 acceptance gates.**

The user may specify another minimum, e.g. **“Progress this issue by at least 12 acceptance gates.”** Only this explicit progression instruction authorises a multi-gate batch for that active issue; ordinary “fix issue” wording does not imply it. If a child itself is too large and cohesive to split, request authorisation when that child becomes active.

For an authorised batch, work in dependency order; split broad gates where genuinely needed; add newly discovered criteria to the issue and dashboard; update relevant subsystem and global security-hardening documents when warranted; and count only gates whose acceptance requirements are met with recorded evidence. Eight (or the user-specified count) is a minimum, not a cap. Do not manufacture gates. If fewer legitimate gates remain or blockers intervene, complete all eligible work and report the shortfall/blocker.

## Structured issue records are mandatory

For every issue triage or execution workflow, also follow [devdocs/development/issue-tracking-and-ai-workflow.md](../../../devdocs/development/issue-tracking-and-ai-workflow.md).

- Treat the issue as a concise control record, not a chronological transcript.
- Use the repository structured-work-item template for new issues.
- Search for duplicates before creating children; create children only for independent deliverables, distinct platform/domain work, blockers or work that benefits materially from parallel ownership.
- Keep parent-level outcome gates in the parent and implementation-specific gates in the child. Maintain the parent's child register as children are created and resolved.
- Maintain typed relationships, PR/commit register, concise dated update log, technical-document links and exact verification evidence.
- Separate implementation from execution/verification; a checkbox is complete only when its stated evidence exists.
- Before closure, reconcile parent criteria, child completion, merged PR state, documentation and test evidence. Never close solely because a checklist is checked.

## Acceptance-criteria readability
When writing or revising acceptance criteria, follow section 14 of the canonical issue standard. Keep each gate concise and independently testable. Put shared dependencies/constraints once under the parent acceptance group as a short bulleted reference list; group related issues by workstream, link each issue once, and state ownership boundaries once. Do not repeat long linked issue-title chains or identical criterion paragraphs in every sub-gate. Preserve stable IDs, all dependencies, and all acceptance obligations when simplifying wording. Update the live progress dashboard to match the revised gate descriptions.


## Evidence-based completion meter

For every substantial issue with granular acceptance gates, include a completion-meter acceptance criterion and display an overall meter near the top of the issue and its single maintained dashboard. Count only granular execution gates marked VERIFIED with the required evidence recorded. IMPLEMENTED / UNVERIFIED, VERIFICATION PENDING, BLOCKED and NOT STARTED are incomplete. Exclude N/A only after explicit maintainer approval. Recalculate the denominator whenever gates are added, split, merged or formally retired. Show exact verified/total, percentage to one decimal place, a 20-cell Unicode block meter (20 cells, 5% each), and a per-parent-AC verified/total table including zero-progress groups. Exclude the reporting-governance gates that define the meter itself from its numerator and denominator; state this self-reference rule in the issue. Validate totals against gate rows whenever updating the dashboard. A visual bar never substitutes for evidence or gate-level status.
