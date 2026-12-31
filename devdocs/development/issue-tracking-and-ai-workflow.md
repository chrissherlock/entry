# GitHub Issue Tracking & AI Work Execution Standard

**Status:** Proposed repository standard  
**Audience:** Maintainers, contributors, coding agents and issue-triage agents  
**Applies to:** Bugs, defects, security findings, technical debt, feature work, investigations and parent/umbrella issues

This standard defines how work is represented in GitHub so a human can understand it quickly and an AI agent can execute it safely, report progress truthfully and leave an auditable record.

## 1. Distinct records, distinct responsibilities

| Record | Authoritative responsibility | Must not become |
|---|---|---|
| **GitHub issue** | Problem, outcome, scope, acceptance criteria, status, relationships and concise history | A chronological transcript or enormous speculative test catalogue |
| **Child issue** | One independently actionable work package with its own criteria and evidence | A vague task bucket or duplicate of the parent |
| **Pull request** | Code/document changes, review discussion, CI and merge state | The only place where the problem or acceptance criteria exist |
| **Technical/domain document** | Detailed domain model, architecture, threat model, design alternatives, decisions, sources and procedures | A substitute for a trackable GitHub issue |
| **Commit** | Atomic, reviewable change linked to issue(s) | A substitute for test evidence or a closure explanation |

The issue is the control record. The technical document is the explanation record. The PR is the change/evidence record. Link them explicitly.

## 2. Choose the right issue shape

### 2.1 Standalone issue
Use one issue when a single contributor/agent can reasonably implement and verify the complete change as one coherent work package.

### 2.2 Parent / umbrella issue
Use a parent when the outcome spans multiple independently actionable work packages, technical domains, teams, platform-specific implementations or dependency stages.

A parent states the overall problem, system-level outcome, scope boundaries, parent-level acceptance criteria, dependencies and sequencing. It maintains an early, nested child-issues checklist, PR register and concise status roll-up. A parent is not complete merely because its children are closed: parent-level integration and outcome criteria must also pass.

### 2.3 Child issue
Create a child only when at least one condition is true:
- it can be implemented, reviewed or released independently;
- it has a distinct technical owner/domain or platform-specific verification requirement;
- it is a prerequisite that can block other work;
- it is large enough to need its own criteria, PR or evidence trail;
- parallel execution materially reduces risk or elapsed time.

Do **not** create a child merely to split a short checklist, a few files, or sequential steps one agent can complete coherently in the parent. Do not create a child for a question that can be answered during the current investigation unless the decision itself needs separate tracking.

Before creating a child:
1. Search open and closed issues for duplicates and existing coverage.
2. Check whether an existing issue should be expanded or linked instead.
3. Confirm a distinct deliverable and independently verifiable criteria.
4. State parent, dependencies, scope and expected evidence.
5. Add the child to the parent's register immediately.

If the child cannot be described as a concrete deliverable, do not create it yet.

## 2.4 Parent-first, dependency-aware issue-resolution workflow

The issue hierarchy is an execution order, not merely a reporting structure. When asked to fix an issue, use this parent-first, depth-first sequence:

1. **Reassess the current parent first.** Fetch the issue, its ancestors, existing children, linked PRs and dependencies. Confirm the current parent-level outcome and what work belongs directly to the parent.
2. **Attempt the parent-owned work directly before descending.** Fix and verify the coherent work that can be completed in the current parent. If this satisfies the parent's own acceptance criteria, update the issue/evidence, close it only if the closure rules are met, report the result, and stop. Do not descend into child issues during this fixing pass merely because they exist; leave separately tracked child work for a later explicit continuation.
3. **Decompose only when necessary.** If the parent cannot be completed directly because distinct, independently actionable deliverables remain, first reuse suitable existing child issues; search for duplicates before creating any new ones. Create children only under section 2.3. Give each child a concrete outcome, its own hierarchical acceptance gates, dependencies and verification evidence. Add every child to the parent's early child-issues checklist and link it from the parent's acceptance criteria/checklist in the same work session.
4. **Select the next child in dependency order.** Work on the first unblocked child only. Apply this same parent-first assessment recursively to that child. If it needs its own children, resolve those descendants before moving to the next sibling. This is depth-first traversal: finish the current child branch before starting another sibling.
5. **After a child is completed, immediately return to its immediate parent.** Review the child's actual deliverable against the parent's relevant outcome. Once accepted, immediately edit the immediate parent's `## Child issues` section on GitHub to tick `- [x]` on the child just fixed (and reconcile any ancestor trees that list it) **before** moving to any sibling or other issue. A parent comment alone does not satisfy this step. Update the parent's progress dashboard, report the completed child and current parent status, then pause for the user's **“continue”** (unless the user explicitly authorised an uninterrupted run).
6. **On continuation, reassess the parent.** Determine whether the newly completed child, together with work already done, now allows the parent to be completed directly. If so, implement/verify the remaining parent-owned integration work and close only when all parent-level criteria pass. Otherwise select the next unblocked child and repeat.
7. **Close upward, never by assumption.** A child's closure does not automatically close its parent. A parent closes only after all required child deliverables are reviewed, all child links/checklists are reconciled, and the parent's own integration/system-outcome acceptance criteria are verified. Then return to the parent's parent and repeat the same reassessment.

Existing children do not automatically mean the agent should skip the parent-first assessment. Conversely, completing parent-owned work does not authorise silently ignoring required child deliverables: distinguish required children from optional/adjacent follow-up work and preserve the latter as separate tracked work. Process sibling issues in dependency order by default. Sibling issues may run in parallel only when the parent issue declares them in a parallel-safe execution group, their conflict surfaces are isolated or coordinated, and the user has explicitly authorised concurrent sibling execution. Do not continue past the user pause point unless the user explicitly asks for a broader uninterrupted run.

The acceptance-gate standard applies independently at every level: parent issues carry system outcomes and a complete nested child-issues checklist; each child carries its own deliverable and hierarchical acceptance gates. A progression instruction applies to the specifically named current issue only; it does not silently authorise batched execution of every descendant. If a child itself is too large and cohesive to split, request the same explicit progression authorisation when that child becomes the active issue.

## 2.5 Issue title standard

The issue title is the short, searchable statement of the work item. It must let a reader understand the affected subject and the intended change or problem without opening the body. Write titles consistently; do not use the title as a substitute for metadata, hierarchy or acceptance criteria.

### Required construction

Use a concise, specific, outcome-oriented phrase in this form:

`<strong action or problem> <affected subject> [<important boundary/context>]`

Prefer an active verb that states what must change or what invariant must be enforced. For defects where the desired change is not yet known, state the observable failure precisely rather than inventing a solution.

Examples:
- **Good:** `Enforce authenticated-system ownership in Catalog tutorial reset API`
- **Good:** `Prevent path reuse while Catalog deletion cleanup is pending`
- **Good:** `Reject unmapped legacy roles when deriving module grants`
- **Good:** `Preserve single-rounding semantics in Logic-to-device width conversion`
- **Weak:** `Fix tutorial reset` — does not identify the failure or boundary.
- **Weak:** `Catalog security issue` — names a topic, not the work.
- **Weak:** `Update model and tests` — describes implementation activity, not the required outcome.
- **Weak:** `P0 Catalog reset bug` — puts triage metadata in the title instead of the metadata table.

### Mandatory rules

1. **Lead with the work:** Start with a meaningful action verb (for example Enforce, Prevent, Reject, Preserve, Ensure, Define, Document, Remove, Support) or a precise problem statement when the fix is not established.
2. **Name the subject:** Identify the relevant domain, component, API, data or invariant. Include a boundary such as authenticated-system ownership when it distinguishes the issue from adjacent work.
3. **Be outcome-oriented:** Describe the behaviour or condition to achieve, not merely the files to edit, tests to add, or process to perform.
4. **Be specific and standalone:** A reader should understand the title without relying on a parent title, issue number or surrounding conversation. Use domain terms consistently with the code and canonical documentation.
5. **Keep it concise:** Prefer one short line, generally about 8–16 words. Retain necessary technical specificity rather than truncating into ambiguity. Avoid trailing punctuation.
6. **Do not encode metadata in the title:** Do not add priority, impact, urgency, wave, scope labels, status, dates, assignee, milestone or progress percentages.
7. **Do not encode hierarchy in the title:** Do not prefix titles with `[Child of #N]`, `[Parent]`, `[P0]` or similar tags. Parent/child relationships belong in the metadata table, issue links and the early child-issues checklist.
8. **Avoid generic or activity-only wording:** Avoid titles such as `Fix bug`, `Investigate issue`, `Code cleanup`, `Update tests` or `Improve security` unless the subject and intended outcome are made explicit.
9. **Use consistent casing:** Use sentence case; capitalize proper nouns, product/domain names, acronyms and code identifiers as required. Do not use all caps for emphasis.
10. **Preserve identity when revising:** Improve clarity without silently broadening or narrowing the issue's agreed scope. Update linked references only when a title is repeated as prose; GitHub issue links themselves remain stable.

The issue template and all agent workflows must use this title standard. Agents must inspect the issue's actual scope and acceptance criteria before proposing a title; they must not mechanically derive it from labels or parent titles.

## 3. Canonical issue body structure

Every maintained issue body **must begin with the canonical metadata table**. The table is the first rendered content: do not put a title, introductory paragraph, quote, heading such as `## Metadata`, status badge or other prose before it. Use exactly these two column headings:

| Issue attribute | Details |
|---|---|

Include applicable metadata rows for **Issue type, Scope, Impact, Urgency, Priority, Wave, Parent, Depends on, Resolved prerequisites and Related work**. The **Parent** row is mandatory for every child or issue nested beneath a parent/umbrella issue; omit it only for a genuinely top-level issue. Do not add an explanatory third column. Put the selected value and its concise rationale together in the **Details** cell. The detailed sections below provide the full explanation; the table is the quick-reference index.

After the metadata table, use the following section order. This sequence is normative, not an illustrative preference:

1. **Purpose / problem** — observable problem, expected versus actual behaviour, affected users/systems and credible impact.
2. **Desired outcome** — the observable state that will be true when the issue is complete.
3. **Scope** — included work and explicit exclusions. Use `### Included` and `### Excluded` subsections where useful.
4. **Child issues** — required immediately after Scope when the issue has direct children. Show every direct child and every descendant in one nested GitHub task list, with each descendant indented beneath its immediate parent. Use linked issue numbers/titles and a checkbox for every issue. This places the complete work breakdown near the top, after the reader has seen the issue's scope and before hierarchy/acceptance detail. Omit the entire section when there are no children.
5. **Parent / hierarchy** — parent link, issue role, ownership boundary and reason for the hierarchy. Keep this distinct from blocking dependencies.
6. **Documentation impact and required updates** — identify canonical documents to create/update, the expected change and owning workstream; explicitly state `None — [reason]` when no documentation change is warranted. Mandatory for every issue.
7. **Acceptance criteria** — stable outcome groups and independently verifiable granular gates where the work warrants them. Keep the acceptance contract here; do not mix mutable gate status/evidence tables into the criteria themselves.
8. **Acceptance execution order** — mandatory for every issue with acceptance criteria. Define the dependency graph, execution waves, parallel-safe lanes, shared-resource coordination and integration barriers. Keep the next action at the earliest incomplete unblocked lane and record justified exceptions.
9. **Live granular acceptance-gate progress** — required for substantial issues with hierarchical/multiple granular gates. This first-class issue-description section contains the live meter, group summary, per-gate statuses, exact evidence, blockers, approved N/A/deferred dispositions and concise update history. It must immediately follow Acceptance execution order and precede Current status. Do not put this dashboard in a comment.
10. **Current status** — concise current snapshot separating implementation from verification, blockers and next action.
11. **Work plan / next actions** — ordered, actionable next steps; do not turn this into a speculative diary.
12. **PR / commit register** — relevant linked PRs/commits, their contribution and current state/evidence. Omit only when genuinely inapplicable.
13. **Related issues / dependencies** — typed blocking, blocked-by, resolved-prerequisite, related and supersession relationships. Do not duplicate the metadata table verbatim.
14. **Technical / domain explanation** — domain orientation, ownership boundaries, canonical documents, source paths/symbols, assumptions and primary references.
15. **Evidence / verification** — exact commit, environment, commands or workflow runs, results and limitations. Keep historical/superseded evidence clearly labelled.
16. **Update log** — concise dated entries for material decisions, scope changes and evidence changes.


## Acceptance execution order

Acceptance execution is a dependency-ordered plan, not an assumed single-file queue. Model granular acceptance gates as a directed acyclic graph (DAG): each gate is a node, and each genuine blocking prerequisite is a directed edge from prerequisite to dependent. The plan must make both the required order and safe parallel work explicit.

### Required execution classification

Every granular gate must declare one of these classifications in addition to its six acceptance points:

- **SEQUENTIAL:** Must wait for one or more named prerequisite gates. It has no parallel group.
- **PARALLEL:** Has no direct or transitive dependency on another gate in the same execution wave, and its mutable implementation/test/documentation surfaces do not conflict with other gates in that wave.
- **PARALLEL — COORDINATED:** Its outcome is independent, but it shares files, interfaces, schemas, fixtures, environments or other mutable resources with another gate. State the ownership split, edit boundary or integration coordination needed to prevent conflicting changes.
- **INTEGRATION:** Depends on multiple upstream gates and verifies their combined result. It cannot be accepted until every required upstream gate has passed.

Every gate must also state its parallel group (for example PG-01, or None), its direct Dependencies by stable AC ID, and its conflict surface (specific files, APIs, schemas, fixtures, environments or None). Use the six-point Dependencies field for the actual prerequisite IDs and reasons. Do not use numbering or group order as an implied dependency.

### Required dependency and parallelism plan

For every issue with multiple granular gates, include a compact execution plan under this section. Use a table or Mermaid dependency graph where that improves clarity. The plan must show:

| Field | Required meaning |
|---|---|
| Gate / lane | Stable AC ID or parallel-group ID |
| Direct prerequisites | Exact AC IDs that must pass first, or None |
| Execution classification | SEQUENTIAL, PARALLEL, PARALLEL — COORDINATED or INTEGRATION |
| Parallel group | Shared group ID, or None |
| Conflict surface / coordination | Shared mutable resources and the isolation or coordination plan, or None |
| Acceptance barrier | What must pass before dependent or integration work starts |

A parallel group is a set of currently unblocked gates that can proceed concurrently. Gates may share a parallel group only when there is no dependency path between them. A dependency declared anywhere in the DAG takes precedence over a parallel-group label. If the conflict surface is shared, classify the gates as PARALLEL — COORDINATED and state how edits, ownership and integration will be isolated. If safe isolation cannot be established, classify the gates as SEQUENTIAL.

Do not infer parallel safety merely because gates have different IDs, owners or test commands. Check source files, generated files, public interfaces, migrations, fixtures, documentation ownership, shared test state, runtime environments and merge dependencies. Distinguish logical independence from merge independence.

### Scheduling and acceptance rules

1. Execute only gates whose direct prerequisites are VERIFIED with their required evidence. A gate with no prerequisites is immediately eligible.
2. Gates in the same PARALLEL group may be implemented and verified concurrently when their declared conflict controls are in place. Use separate branches/worktrees or clearly partitioned ownership; do not have contributors overwrite the same branch or issue body concurrently.
3. Within each execution lane, retain the one-granular-gate-at-a-time implementation, evidence, report and exact-head CI cadence below. Parallel lanes do not combine their acceptance decisions: update and assess every gate independently.
4. A single agent must not silently start concurrent implementation lanes. Concurrent execution by multiple agents/contributors, or orchestration of multiple lanes by one agent, requires explicit user authorisation and an issue plan that declares the lanes parallel-safe. The user may authorise a wider parallel run once; do not ask again for every gate in that approved plan.
5. A gate classified PARALLEL — COORDINATED may run concurrently only after its named conflict controls, file ownership and integration method are agreed. Otherwise serialize it.
6. An INTEGRATION gate starts only after all of its declared upstream gates are VERIFIED and their exact evidence is recorded. It verifies the combined behaviour and does not replace the individual gate acceptance records.
7. Do not skip a prerequisite because a dependent gate is urgent, easy or already implemented. If a genuine blocker requires out-of-order work, record the reason and return to the earliest incomplete eligible lane when the blocker is removed.
8. If the DAG is cyclic, incomplete or inconsistent with the technical design, stop and correct the acceptance dependencies before implementation. Update Acceptance criteria, this execution plan and the live progress dashboard together.
9. A group checkbox is accepted only when all required gates in that group are VERIFIED and the group outcome is reviewed. Parallel completion does not weaken this acceptance barrier.

The execution plan must identify the current eligible gates, blocked gates and next integration barrier. A safety or data-integrity concern may require a bounded containment action outside the normal plan. Record why, then resume the earliest incomplete eligible lane.

### One-gate execution, pause-and-report and CI progression (mandatory)

Keep the one-gate execution cadence within each lane. Do not combine implementation or acceptance decisions for different gates. Declared independent lanes may progress concurrently only under the authorisation and conflict controls in the dependency plan.

For each gate in each lane, follow this exact sequence:

1. **Complete one gate:** Implement only the current granular gate within its bounded scope. Run its focused tests and required local checks.
2. **Update the issue:** Synchronise that gate's acceptance checkbox, live progress row, exact test evidence, lane status, work plan, PR/commit register, evidence section and update log. Coordinate issue-body updates through one owner. Re-fetch and inspect the complete issue for consistency.
3. **Report and submit for CI:** Report exactly what changed, what was tested (include commands and results), what evidence was recorded, and the CI state. Submit/push that lane's change so required CI runs. This is a reporting boundary, not a request for approval.
4. **Prepare the next gate in the same lane while CI runs:** Inspect its requirements and dependencies and draft a bounded plan. Do not implement the next gate in that lane or modify its tests while required CI for the current gate is pending. Other independently authorised lanes may continue.
5. **Advance within the lane only on exact-head green CI:** All required CI for that lane's current commit/PR head must pass before that lane advances or merges. Do not mark the gate VERIFIED while required CI is pending, failing or cancelled.
6. **Stop that lane on failure:** If CI fails, is cancelled or reveals flaky tests, stop progression in the affected lane. Diagnose and fix the current gate, rerun focused verification, update its evidence and obtain successful CI for the resulting exact head. Other lanes may continue only if the failure does not invalidate their dependencies or shared assumptions.
7. **Integrate only at the declared barrier:** Reconcile parallel branches against the latest base, resolve conflicts, run the combined integration verification and then accept the INTEGRATION gate. A green result on one lane does not validate another lane or the combined result.

Parallel CI jobs may validate the same unchanged commit. Do not create competing heads for the same lane or modify shared files concurrently without the declared coordination plan.

### Execution-ready acceptance gates and efficient verification (mandatory)

Acceptance criteria define the required system outcomes; granular gates define the ordered, independently verifiable outcomes used to establish them. A gate is an execution contract, not a miniature task list.

For each granular gate, provide enough precision to execute and assess it without repeatedly reconstructing intent. Include, directly in the gate or in a concise shared explanation applying to its sub-gates:

1. **Objective:** the exact behaviour, invariant or deliverable that must be true.
2. **Bounded scope:** the relevant components, data, interfaces or behaviour, including important exclusions where ambiguity is likely.
3. **Dependencies:** prerequisites and the reason they must precede this gate.
4. **Verification method:** the relevant tests, checks, source/architecture inspection or platform-specific procedure.
5. **Required evidence:** the result and evidence sufficient to mark the gate VERIFIED, including any required environment or mutation-safety assertion.

Keep gate wording concise. Put shared scope, dependencies and verification conventions once at the parent group when they genuinely apply to all its sub-gates; do not repeat long descriptions in every row. Link to canonical technical explanations rather than copying them into the issue.

**Choose the right granularity — one independently testable behaviour per criterion:**
- A criterion or granular sub-gate MUST describe one observable behaviour, invariant or deliverable with one coherent pass/fail decision. It must not bundle several behaviours merely because they belong to the same feature, module, API, screen, workflow, implementation change or test suite.
- **Mandatory split test:** Ask whether each stated behaviour could pass while another stated behaviour fails, or whether a reviewer/tester could reasonably report a partial pass. If yes, they are independently testable and MUST be separate criteria or sub-gates, with separate checkboxes, stable IDs, pass conditions and evidence. Do not leave them combined as a list of clauses under one checkbox.
- Also split when behaviours have different owners, dependencies, mutation boundaries, failure/recovery paths, security or accounting consequences, platform requirements, operational procedures, or verification methods. A shared implementation or a single test command does not make distinct outcomes one criterion.
- Keep checks together only when they jointly establish the same indivisible invariant or one behaviour's normal input/edge/failure cases, and no meaningful partial acceptance is possible. For example, several malformed-input cases may stay together under one input-validation behaviour; independently passing FIFO and moving-weighted-average costing behaviours must not.
- Use a practical granularity: one criterion per independently pass/fail behaviour, not one criterion per file, function, test assertion, test case, code edit or implementation step. Do not split a single invariant into artificial micro-gates or inflate the progress denominator.
- When a criterion has multiple verbs or outcome clauses (for example “persist, publish, retry and reconcile”), assess each clause with the mandatory split test. Keep it combined only when all clauses are inseparable parts of one behaviour and cannot be accepted independently.
- If an existing criterion fails this test, split it before implementation or as soon as the issue is reviewed. Preserve the original ID for the retained/primary outcome, assign new stable hierarchical IDs to the separated outcomes, and record the ID mapping and reason. Update Acceptance criteria, the dependency graph/execution plan and the live progress dashboard together. Do not silently drop, weaken or mark any portion complete by association.
- Batch inspection and test discovery where efficient, but implement and accept each granular gate independently within its execution lane. Inspection batching is not permission to combine acceptance outcomes or bypass a gate's CI barrier.

**Execution planning and batching:**
- Before implementation, establish a brief execution plan covering the dependency DAG, currently eligible gates, parallel groups, conflict surfaces, integration barriers, inspection targets, likely change boundary, existing/missing test coverage, available execution capabilities and required evidence.
- Inspect relevant implementation and tests for multiple eligible gates together when useful. Identify coverage gaps and resource conflicts before editing; do not infer that shared implementation or a common test suite makes gates parallel-safe.
- Implement one granular gate at a time within each lane. A later sequential gate must not be implemented while the preceding gate's required exact-head CI is pending. Independent authorised lanes may progress concurrently only under their declared conflict controls. Assess, evidence and update every gate independently.
- A focused test run may support multiple gates only when the gates' implementation and acceptance boundaries are independently preserved and the results identify the evidence for each. Each lane still requires its own exact-head CI barrier before advancing.
- Complete all assistant-accessible inspection, implementation, test authoring, review and repository administration before requesting user execution. Request user execution only for a genuinely unavailable local, platform or device capability, using the minimal actionable handoff required by the execution-ownership rules.
- After user evidence arrives, assess it against each gate's required evidence and resume assistant-owned issue/PR maintenance and remaining work.

**Keep work states distinct:** NOT STARTED, IN PROGRESS, IMPLEMENTED / UNVERIFIED, REVIEWED / UNVERIFIED, VERIFICATION PENDING, BLOCKED and VERIFIED may be used as appropriate. Implementation, authored tests and source review do not establish execution. Mark a gate VERIFIED only when its specified verification has actually run or the explicitly required non-execution evidence has been obtained and reviewed. Never claim broader coverage than the evidence supports.

If a gate cannot be made execution-ready without a design decision, record the unresolved question and stop at that boundary rather than guessing. If a gate's verification method or scope changes, update the acceptance contract and progress record together.

### Child checklist rules

- **Show the complete descendant tree.** A parent issue lists its direct children and all deeper descendants, not just the first level. Indent each descendant beneath its immediate parent so the real hierarchy is visible without opening every issue.
- **One checkbox per issue.** Use GitHub task-list syntax, for example:
  ```markdown
  ## Child issues
  - [ ] [#120 — Parent child](https://github.com/example/repo/issues/120)
    - [ ] [#124 — Nested child](https://github.com/example/repo/issues/124)
      - [x] [#129 — Completed grandchild](https://github.com/example/repo/issues/129)
  ```
- **Derive every checkbox from live state and acceptance.** Check an issue only when it is closed in GitHub **and** its immediate parent has reviewed and accepted the child deliverable. A merged PR, high progress percentage, passing CI on its own, or closure without parent acceptance is not enough. If closed but awaiting parent acceptance, leave it unchecked and explain the state briefly beside the link.
- **Keep descendant states independently visible.** A completed grandchild may be checked even while its parent remains open, provided the grandchild is closed and its immediate parent's acceptance is recorded. Do not automatically check descendants when an ancestor closes, or check an ancestor merely because its descendants are complete.
- **Synchronise the tree.** Update the affected parent and ancestor checklists whenever an issue is created, closed, reopened, reparented or its parent acceptance changes. Preserve the actual hierarchy; do not flatten descendants into sibling items.
- **Do not duplicate the tree later in the issue.** This early `## Child issues` section is the authoritative checklist. Other sections may explain dependencies or ownership, but must not maintain a second child-status table.

These are the canonical section headings and order. Do not insert a separate Metadata heading. Do not move the metadata table below Purpose / problem. Do not reorder sections to suit an agent's preferred writing style. Omit only sections that genuinely do not apply, and never leave empty boilerplate or placeholder rows in a live issue. Where a section contains subsections, keep them within that section and do not promote them to peers of the canonical headings.

The issue template must begin with the same metadata table and follow this same sequence. The agent directive and issue-triage skill must point to this section rather than maintaining competing copies of the section order.
## 3.1 Issue metadata: purpose, meaning and correct use

Metadata is the classification and scheduling layer of an issue. It lets QA, developers and maintainers answer different questions without having to infer intent from the title:

- **What part of the product is affected?** Scope.
- **How serious is the consequence?** Impact.
- **How quickly must we respond?** Urgency.
- **What overall order should the work receive?** Priority.
- **Where does it sit in the planned execution sequence?** Wave.
- **What must happen first?** Dependencies.
- **What has already been satisfied?** Resolved prerequisites.
- **What is connected but not a blocker?** Related work.
- **Where does this issue sit in the work hierarchy?** Parent / child relationship.

These fields are deliberately separate. Do not use one field as a substitute for another. For example, a P0 issue is not automatically Wave 1 if it is blocked by a prerequisite; a high-impact issue is not automatically urgent if the consequence is remote; and a related issue is not a dependency merely because the topics are similar.

### Scope

**Question answered:** What is the smallest product or engineering boundary that contains the change?

Scope is used to route work to the right domain, identify shared ownership and group issues that touch the same subsystem. It is not a measure of importance, size or difficulty.

Use exactly one scope label per issue:

- `scope:module:<name>` — the issue is contained within one named ERP module. Use the canonical module key, for example `scope:module:books`, `scope:module:leasing`, `scope:module:catalog` or `scope:module:tutorials`.
- `scope:cross-cutting` — the issue crosses two or more modules or a shared integration seam, such as module-to-ledger events, shared outbox behaviour or a cross-module workflow.
- `scope:global` — the issue affects shared platform capabilities or repository-wide conventions, such as authentication, RBAC, audit infrastructure, the application shell, system settings or common developer workflow.

Choose the narrowest scope that truthfully contains all affected behaviour. Do not choose a module merely because that is where the first symptom appeared if the cause or required fix belongs to shared infrastructure. If the boundary is uncertain, investigate before assigning the label and explain the decision in the issue.

### Impact

**Question answered:** How much harm or loss can occur if the issue remains unresolved?

Impact describes the consequence to users, the business, data, security, operations or maintainability. It is about the magnitude and reach of the outcome, not how soon it must be fixed.

Use one impact value in the metadata table:

- **Critical** — credible potential for catastrophic or system-wide harm: unauthorised access to highly sensitive data or control boundaries, irreversible or widespread financial/data corruption, systemic ledger-integrity failure, or a production outage that prevents essential business operation.
- **High** — substantial harm to an important workflow or control: material financial misstatement risk, significant security/privacy exposure, loss or corruption of important records, or a major workflow unavailable to a meaningful user group.
- **Moderate** — bounded but real harm: a non-trivial workflow is degraded, a recoverable data or validation problem affects a limited area, or users need a material workaround.
- **Low** — limited inconvenience or quality degradation: cosmetic defects, minor usability friction, low-risk documentation gaps or maintenance issues with no material current user/control consequence.

Assess the credible consequence if the defect is exercised, not merely the number of lines changed or the apparent size of the code change. State the affected users/systems and the concrete consequence in the issue's problem/impact description. If consequences differ, record the highest credible impact and explain the conditions.

### Urgency

**Question answered:** How soon does action need to begin to prevent the impact, contain exposure or meet a real deadline?

Urgency describes time sensitivity. Consider active exploitation, whether harm is ongoing, exposure duration, whether a workaround exists, deadlines, operational windows and how quickly the risk can worsen.

Use one urgency value:

- **Immediate** — harm is occurring now or a credible imminent threat requires containment; examples include active exploitation, ongoing unauthorised access, active data corruption or a production-critical outage.
- **High** — action is needed in the current work cycle because delay materially increases exposure or risks missing a near-term operational, regulatory or release deadline.
- **Normal** — should be scheduled through the ordinary prioritised backlog; there is no evidence that a short scheduling delay materially increases harm.
- **Low** — timing is flexible; work can be planned around higher-value or prerequisite work without meaningful additional harm.

Do not label an issue Immediate simply because it is important, frustrating or old. Record the event, deadline or worsening condition that makes it time-sensitive. If no such condition exists, use Normal or Low.

### Priority

**Question answered:** Given impact, urgency, dependencies and strategic importance, how high should this issue rank against other work?

Priority is the triage decision used to compare issues and allocate engineering/QA attention. It is informed by impact and urgency, but is not a synonym for either. It also considers whether the issue blocks foundational work, compromises a control/invariant, or prevents other committed work.

Use exactly one priority label:

- **P0 — Critical / must address before ordinary work.** A severe security or ownership bypass; credible risk to ledger/accounting integrity or irreversible data; a foundational defect that makes essential downstream work unsafe; active production-critical failure; or similarly exceptional risk. P0 work normally receives immediate triage and containment. Do not use P0 for ordinary feature gaps or merely because many issues depend on it.
- **P1 — High / next planned priority.** A major core-workflow failure, significant validation or audit/control gap, important integration defect, or issue with substantial user/business impact that does not meet the P0 threshold. Schedule ahead of routine improvements.
- **P2 — Normal / planned improvement.** Bounded workflow gaps, moderate defects, UX refinements, maintainability and documentation improvements that do not create a material immediate control or integrity risk.

Priority is a judgement, not a mathematical formula. Use this decision sequence:

1. Establish the credible impact and document it.
2. Establish urgency and the evidence for time sensitivity.
3. Check for security, privacy, accounting, data-integrity, safety or irreversible-operation invariants; a credible breach can elevate priority.
4. Identify whether the issue is a prerequisite that blocks other work and whether that blocked work is genuinely dependent on it.
5. Assign P0, P1 or P2 and explain any non-obvious judgement in the issue body.

As a consistency guide: Critical impact plus Immediate urgency will normally be P0; High impact plus High urgency will normally be P1 and may be P0 where a critical control/invariant is threatened; Moderate or Low impact with Normal/Low urgency will normally be P2. This guide does not replace engineering judgement or the P0 criteria. Never lower a priority simply because the fix is difficult, and never raise it solely because implementation is easy or politically visible.

### Wave

**Question answered:** In what staged execution cohort should this issue be worked?

A wave is a group of issues intended to be made ready for execution in the same stage of the roadmap. The term *wave* is intentional: work is released in successive cohorts, like waves moving through a system. Each cohort can be prepared, executed and verified; the next cohort follows when its prerequisites and integration points are ready. The metaphor describes sequencing and flow, not severity, team size, sprint duration or a fixed calendar commitment.

Waves are used to:
- make dependencies visible and prevent downstream work starting on unstable foundations;
- group compatible work so shared files, modules and test suites can be examined together;
- separate foundational safety/integrity work from dependent integration, workflow and polish;
- give QA a meaningful order for test planning and regression coverage;
- let maintainers see what is ready, what is blocked and what becomes ready next.

Wave numbers are **relative execution order**, not priority labels. A Wave 3 P0 issue can be valid if a Wave 1 prerequisite must land first; it remains P0 and should be treated as a blocker to the dependent work. Conversely, a Wave 1 issue is not automatically P0: it may be a low-priority prerequisite deliberately scheduled early for sequencing reasons.

Assign a wave only after examining the dependency graph and readiness:

1. Identify prerequisites and shared technical foundations.
2. Put unblocked foundational work in the earliest suitable wave.
3. Put dependent integration and core workflow work in a later wave.
4. Put module-specific refinement, UX and lower-risk improvements after the foundations they rely on.
5. Group issues with overlapping files or test surfaces where doing so reduces repeated setup or integration risk, without obscuring independent acceptance.
6. Re-evaluate wave assignments when prerequisites close, new blockers are discovered or the plan changes.

The existing four-wave taxonomy is a starting scheduling model, not a permanent law:

- **Wave 1 — Foundations and critical controls:** unblocked P0 ledger/accounting integrity, security/RBAC/SoD guards and foundational plumbing.
- **Wave 2 — Integration and core workflows:** cross-module integration, module consolidation/merges and core workflow fixes that rely on Wave 1 foundations.
- **Wave 3 — Module workflows and assurance:** single-module workflow/UX improvements, validation and mutation audit trails that rely on the earlier foundations.
- **Wave 4 — Refinement and hygiene:** P2 polish, tutorial refinements, draft-preview convenience, documentation and code hygiene.

Use additional sequential waves or re-index remaining open work when the active plan changes. Do not force an issue into a wave whose prerequisites are not met. A wave is not a sprint, does not promise a delivery date and does not authorise executing every issue in it without the user's agreed scope.


### Worked examples: applying waves, dependencies and QA planning

The examples below are illustrative. Use the repository's actual issue relationships, risk and evidence when classifying real work; do not copy example labels without checking the facts.

#### Example A — a foundational prerequisite and a dependent workflow

Suppose the backlog contains these issues:

| Issue | Work | Relationship | Classification |
|---|---|---|---|
| A | Correct a shared permission check that can allow an unauthorised posting action | Foundational; no prerequisite | Impact: Critical; Urgency: Immediate; Priority: P0; Wave 1 |
| B | Repair the Books posting workflow that relies on the shared permission check | Depends on A | Impact: High; Urgency: High; Priority: P1; Wave 2 |
| C | Improve the Books posting screen's explanatory text | Related to B, but does not block it | Impact: Low; Urgency: Low; Priority: P2; Wave 4 |

**Why these assignments differ:** A addresses the control that makes the downstream workflow safe, so it belongs in the earliest suitable wave. B cannot be safely completed or accepted until A's permission guarantee exists; its later wave reflects that sequencing, not lesser importance. C is related to the same workflow but is not a prerequisite and can be scheduled independently. Do not mark C as a dependency just because it touches the same screen.

If A is not yet verified, B remains blocked by A even if a developer could begin unrelated investigation or preparation. Record that distinction: preparatory work may be possible, but the dependent acceptance outcome is not ready. Once A is implemented and its required evidence passes, update B's dependency status and reassess whether B is ready to proceed. Do not silently change B's priority or wave merely because A has closed.

#### Example B — why a high-priority issue may be in a later wave

Suppose an issue describes a serious integration failure with High impact and High urgency. It is correctly classified P1, but it depends on a Wave 1 database-transaction invariant and a Wave 2 shared outbox capability. The issue may therefore be assigned Wave 3.

This is not a contradiction:
- **Priority P1** says the issue deserves high attention relative to other backlog work.
- **Wave 3** says its safe implementation and acceptance belong after the required foundations.
- **Depends on** identifies the specific work that blocks the dependent outcome.
- **Urgency High** records why the team should prepare, monitor or escalate it rather than leave it unattended.

The issue must not be pulled forward in a way that bypasses the prerequisite guarantees. Teams can investigate, prepare a test plan or reduce exposure where safe, while keeping the blocked implementation/acceptance status explicit. If the dependency is found not to be real, correct the relationship based on evidence and then reconsider the wave.

#### Example C — how QA uses waves

QA uses waves as a test-planning and readiness sequence, not as a substitute for acceptance criteria:

1. **Before a wave starts:** Review the issues in the wave, their acceptance gates, dependencies, affected modules, shared code and required test environments. Identify prerequisite evidence and prepare test data or fixtures where appropriate.
2. **During the wave:** Verify each issue against its own acceptance gates. Test the changed behaviour and relevant regressions. For shared foundations, include the dependent paths that demonstrate the guarantee is effective; do not accept a foundation solely because its unit tests pass if its contract requires integration evidence.
3. **At the wave boundary:** Report which issues and gates are VERIFIED, which are implemented but unverified, and which are blocked. Record exact commands, environments, commits and results. A wave is not complete merely because its code has merged.
4. **Before dependent work proceeds:** Confirm that required upstream guarantees have passed their specified gates. Communicate residual limitations to developers and maintainers so the next wave does not inherit an assumed guarantee.
5. **When a failure crosses wave boundaries:** Record the defect against the correct owning issue or create a separately scoped issue only when warranted by the issue standard and authorised scope. Link the dependency/related work accurately; do not inflate the current issue's scope to absorb unrelated defects.

A QA plan may prepare tests for a later wave in advance, but execution and acceptance must respect the dependency order. QA should challenge a wave assignment when its prerequisites are missing, stale or insufficiently evidenced.

#### Example D — reassessing a wave when the plan changes

A prerequisite issue may be closed, a new blocker may be discovered, or an architectural decision may change the dependency graph. In that case:

- Recheck the actual dependency and evidence, rather than assuming closure means the guarantee is satisfied.
- Move an issue earlier only if its prerequisites are genuinely met and doing so does not bypass another required control.
- Move an issue later if a newly discovered prerequisite blocks safe implementation or acceptance.
- Keep impact, urgency and priority independently justified; changing a wave does not automatically change them.
- Update the issue's dependency relationships, wave label and concise rationale together, and update the relevant parent/roadmap register where applicable.

**Practical rule:** priority answers *how important is this compared with other work?*; urgency answers *how soon must we act?*; impact answers *how bad is the consequence?*; wave answers *when is this work safely sequenced to execute?*; dependencies answer *what must be true first?* QA and developers should be able to explain each answer independently from the issue record.

### Parent

**Question answered:** Which larger outcome owns this independently actionable work package?

Use Parent for the issue hierarchy: link the immediate parent issue and briefly state the deliverable this issue contributes. Every child issue must identify its immediate parent. A top-level issue omits Parent. Parentage describes ownership and roll-up; it does not, by itself, mean the parent blocks the child or vice versa. Preserve the real hierarchy rather than linking every descendant directly to the top-level umbrella.

### Depends on

**Question answered:** Which issue(s) must be completed before this issue can be implemented or accepted safely?

List only genuine blocking prerequisites. Explain what deliverable is needed and why this issue cannot proceed without it. Dependencies should represent a directed relationship: if A must be completed before B, B is blocked by A. Do not add dependencies for shared topics, convenient ordering, review preference or work that can proceed in parallel. Verify the dependency's current state before scheduling; an open prerequisite keeps the dependent issue blocked unless a documented partial path is safe.

### Resolved prerequisites

**Question answered:** Which former blockers have been completed, and what evidence shows that the dependency is no longer active?

Move a prerequisite here when its required deliverable has been completed and verified sufficiently for this issue to proceed. Link the prerequisite and record the relevant PR/commit or verification evidence where useful. This is historical dependency context, not a claim that every aspect of the other issue is universally complete. Do not leave the same issue listed as both an active dependency and a resolved prerequisite.

### Related work

**Question answered:** What other work is relevant but does not block this issue?

Use Related work for context, coordination, shared design decisions, possible future integration or neighbouring defects that have separate ownership. Explain the relationship. Related work may be open or closed and does not imply sequencing. If it becomes a true prerequisite, move it to Depends on and explain why; if it is independent, keep it Related.

### Issue type and labels

Issue type describes **what kind of work is being tracked**, not its priority or execution order. Use the repository's available issue types or established labels consistently (for example bug/defect, security, feature/enhancement, documentation, investigation, technical debt). Apply multiple descriptive labels only where they add useful classification; avoid creating near-duplicates or using labels as free-form commentary.

The taxonomy labels have distinct cardinality rules:
- exactly one `scope:*` label;
- exactly one `priority:P*` label;
- exactly one `wave:<N>` label while the issue is scheduled into a wave.

Labels such as `bug`, `security`, `architecture`, `area:core`, `impact:high` or `urgency:high` are descriptive facets if those labels exist in the repository. Do not assume a descriptive label replaces the corresponding metadata row. Keep the canonical metadata table authoritative and consistent with labels. Where a repository has not established a controlled label vocabulary for Impact or Urgency, record those values in the metadata table rather than inventing ad-hoc labels.

### Metadata table: canonical meaning and consistency

Use the compact table headed `Issue attribute` / `Details` at the beginning of the issue body. Include applicable rows for **Scope, Impact, Urgency, Priority, Wave, Parent, Depends on, Resolved prerequisites and Related work**. Include issue type when the repository's issue-type mechanism supports it. Each value should be concise, linked where appropriate, and explain non-obvious choices. The detailed problem, impact and acceptance sections provide the fuller explanation; the table is the quick-reference index, not a substitute for those sections.

Before saving an issue, check that:
- metadata values agree with the issue body, labels and actual dependency/parent links;
- the priority is justified by impact, urgency and control/integrity risk;
- the wave reflects readiness and dependency order, not simply priority;
- every listed dependency is genuinely blocking and every related item is explicitly non-blocking;
- the scope is the narrowest truthful boundary;
- no contradictory, duplicate or stale metadata remains.

## 4. Acceptance criteria design

Acceptance criteria are the completion contract. Every issue must contain a `## Documentation impact and required updates` section immediately before `## Acceptance criteria`. This issue-level register names the canonical documents affected by the issue, the intended update and the responsible workstream. It prevents documentation obligations from being hidden in prose or deferred to close-out. Keep it concise and use explicit `None — [reason]` only when the work genuinely has no documentation impact.

The sixth criterion point records the documentation obligations for that specific outcome. Use the issue-level register for the complete cross-issue document inventory and the gate-level point for the updates needed to accept each outcome. A document change that is material, independently reviewable or independently verifiable should have its own granular acceptance gate; do not bury a substantial documentation deliverable in a generic final note. For minor supporting edits inseparable from an implementation gate, name the exact document and expected update in that gate's sixth point.

Each criterion must express one observable outcome or invariant, be independently checkable, identify platform/workflow/evidence where necessary, have a clear pass/fail condition, and distinguish implementation from verification.

### Required six-part criterion structure

Write every independently actionable acceptance criterion or granular sub-gate using the following six numbered points, in this order:

1. **Objective:** State the observable outcome, guarantee or invariant that must be achieved.
2. **Bounded scope:** Define what this criterion covers and, where ambiguity or overlap is possible, what it excludes or leaves to another criterion/issue.
3. **Dependencies:** Name only genuine blocking prerequisites and explain the required relationship. Write **None** when there is no blocking dependency; do not confuse parent hierarchy or related work with a dependency.
4. **Verification:** Specify the method and pass/fail conditions that will demonstrate the objective, including relevant tests, fault injection, platform/workflow checks or manual review as appropriate.
5. **Required evidence:** State what must be recorded to support acceptance: for example exact test/run results, commit and environment, before/after state or hashes, ownership/path identifiers, audit records, screenshots or reviewer decisions. Evidence must be proportionate to the risk and sufficient to reproduce or independently assess the result.
6. **Required documentation updates:** Name each canonical document that must be created or updated for this criterion and state the expected content/change. Identify the owning workstream where this matters. Link existing documents by repository path or URL. If no documentation change is warranted, state **None — [reason]**. Do not use a vague statement such as “update docs as needed”.

Use the six labels verbatim and retain the numbering even when a point is concise. If a point genuinely does not apply, write **None — [brief reason]** rather than silently omitting it. Do not use “Required evidence” as a restatement of the test plan: Verification says how the criterion is tested; Required evidence says what results and artefacts must be retained to prove it passed.

Apply this structure to standalone criteria and granular sub-gates. A parent/group checkbox that represents an independently accepted system outcome also uses the structure. A purely organizational heading that has no acceptance checkbox and is not itself an outcome is not a criterion and does not need the six points.

### Mandatory execution metadata for every granular gate

After the six required points, add these concise fields. They do not replace or weaken the six-point acceptance contract:

7. **Execution classification:** One of SEQUENTIAL, PARALLEL, PARALLEL — COORDINATED or INTEGRATION.
8. **Parallel group:** The stable group ID for concurrent work, or None.
9. **Conflict surface / coordination:** Exact shared files, interfaces, schemas, fixtures, environments or documentation surfaces, plus the required ownership/isolation plan; or None.

The Dependencies point must name direct prerequisite AC IDs and explain why they block this gate. Do not list merely related work as a dependency. A gate with no direct prerequisite may still have a transitive dependency through another gate; the execution graph determines overall readiness. Every declared parallel group must be a valid set of independent, currently unblocked gates, not a cosmetic label.\n\n**The six points are the required structure, not a maximum.** Add further numbered or clearly labelled points whenever additional instructions are needed to make the criterion complete, unambiguous and actionable. Use extra points for material constraints, expected behaviour, edge cases, sequencing, exclusions, ownership boundaries, operational steps or other requirements that do not fit clearly under the six standard headings. Do not omit, merge or weaken any of the six required points to make room; retain their order and add only the detail needed. Clarity, completeness and testability take precedence over keeping a criterion to exactly six points.\n

Avoid needless repetition without dropping the structure. Put genuinely shared context under the parent group once; a sub-gate may refer to that context by stable AC ID in its Bounded scope or Dependencies point, while still stating its own specific boundary and prerequisites. Do not copy long dependency lists or ownership explanations into every child gate. Each criterion must nevertheless remain understandable and independently assessable with its parent context available.

The six points define the acceptance contract, not progress reporting. Keep mutable status, execution history and exact results in the `## Live granular acceptance-gate progress` section; update that dashboard whenever the criterion or its evidence changes. Do not check a criterion merely because its six points have been written.

Use the granularity required by the work, not an arbitrary checkbox target. A small issue may have only a few criteria; a complex security, filesystem, accounting or cross-platform issue may legitimately require dozens or hundreds of granular gates grouped beneath stable parent criteria. Split independently verifiable implementation, failure handling, regression testing, integration, operational and platform-assurance outcomes when their status or evidence can differ.

For substantial work, retain stable high-level acceptance groups (for example AC-01 through AC-33) and give executable sub-gates hierarchical IDs (for example AC-01.1, AC-01.2). The high-level groups preserve the outcome contract; sub-gates are the normal implementation/verification work units. Agents must support bounded-batch instructions such as “progress at least 8 outstanding gates”. Interpret the requested count across eligible lanes: execute gates in dependency order, keep one granular gate per lane, and do not advance a sequential lane until its exact-head CI barrier passes. Continue beyond the minimum when the next gate is independently eligible and the authorised execution plan permits it.

### Standard AI progress command

The ordinary user instruction **“Fix issue #N”** authorises the agent to begin fixing that issue. Before changing code, the agent must bring the existing issue up to this standard: inspect its current scope and dependencies; organise its acceptance criteria into stable, hierarchical outcome groups with granular sub-gates where warranted; add visible acceptance checkboxes; and create or refresh the `## Live granular acceptance-gate progress` section in the issue description for substantial work. Preserve valid existing criteria and IDs where possible, and retain useful history and evidence.

The agent must follow the parent-first, depth-first workflow in section 2.4: assess and attempt the current parent's own work first; only then reuse/create justified children for independent deliverables; resolve one child branch at a time; update and reassess the immediate parent after each completed child; and pause for the user's “continue” before the next sibling. Apply the acceptance-gate standard separately at every level.

If the issue is very large but cannot reasonably be divided into child issues, explain that the work is cohesive but substantial, ensure the issue has been converted to the hierarchical acceptance-gate format, and ask the user to authorise batched progression using this prompt:

> **Progress this issue by at least 8 acceptance gates.**

The user may change the minimum, for example:

> **Progress this issue by at least 12 acceptance gates.**

That explicit progression instruction authorises a batch of at least the stated number of outstanding acceptance gates. The number is a minimum, not a cap or a reason to stop at an arbitrary boundary. Ordinary “fix issue” wording does not itself authorise a multi-gate batch.

For every explicitly authorised progression batch, the agent must:
1. Refresh the issue, parent/child hierarchy, progress dashboard, linked PRs, dependencies, current source and relevant domain/security documents; establish the real current state rather than trusting chat history.
2. Select outstanding gates from the currently eligible dependency waves, prioritising prerequisites and conflict-safe lanes. Inspect related gates together where useful, but preserve the one-gate-at-a-time implementation and CI cadence within each lane.
3. Split a gate when it combines independently implementable or verifiable outcomes. Preserve the original ID and record the split/disposition; add new stable sub-gate IDs to the issue and dashboard.
4. Add genuinely new acceptance criteria discovered through investigation, implementation, code review, security analysis, testing or integration. Update the issue body and its in-description progress section in the same work session.
5. Implement, review and execute the evidence required by each gate. A gate counts toward the requested batch only when its stated acceptance condition is met and its evidence is recorded; authored code or tests alone do not count.
6. Continue until the requested minimum number of meaningful gates is accepted, unless fewer legitimate outstanding gates exist or a blocker prevents further progress. In those cases, complete all unblocked eligible gates and report the exact shortfall and blocker. Do not invent, artificially subdivide or weaken criteria to reach the number.
7. Update relevant subsystem and global security-hardening documents whenever security findings, control changes, threat assumptions or design changes warrant it, including incidental discoveries.
8. Synchronise parent/child checklists, PR/commit references, acceptance checkboxes and progress statuses. Check acceptance boxes only when evidence meets the gate's requirement; keep implementation and verification statuses distinct.

The batch count is a planning target, not permission to skip dependencies, reduce review depth, claim unverified work or stop while a natural in-scope continuation is ready. A user-specified count overrides the default of 8.
The checklist is living, not frozen at issue creation. If source review, implementation, threat analysis, testing or integration uncovers a distinct requirement, add a gate. If a gate is too broad, split it; if gates overlap, consolidate with traceable ID disposition. Update the issue acceptance contract and its `## Live granular acceptance-gate progress` section in the same work session. Never remove or weaken a difficult gate merely to make the checklist shorter. Do not add speculative edge cases solely to inflate counts: each gate must protect a real invariant, behaviour, compatibility requirement or assurance outcome.

### Status vocabulary
- **Not started** — no implementation work begun.
- **In progress** — work underway; outcome not yet complete.
- **Implemented — unverified** — code/docs/tests authored, required execution/evidence not yet passed.
- **Verified** — stated verification executed successfully against identified commit/environment.
- **Blocked** — cannot proceed; name blocker and required action.
- **Not applicable** — explain why; never use to hide incomplete work.

A checkbox is an acceptance/sign-off indicator, not an implementation-progress indicator. Keep it unchecked until the stated completion condition has been evidenced and accepted. For hierarchical criteria, provide a parent checkbox and child/sub-gate checkboxes: check a child only when that gate's own acceptance condition is satisfied; check the parent only when all children are accepted and the parent outcome is satisfied. Track intermediate states (Not started, Implemented / unverified, Verification pending, Blocked) separately in the `## Live granular acceptance-gate progress` section. Test code authored is not a passing test. An open PR is not merged implementation. Linux CI is not native macOS evidence. A static source assertion is not runtime verification.

Where a criterion has implementation and runtime assurance dimensions, split it or show explicit sub-statuses. Never use one checked box to imply both.


### Acceptance gateway: the two checkbox levels

A hierarchical acceptance contract has exactly two distinct checkbox levels in the issue description:

1. **Acceptance-group checkbox** — the parent outcome gate (for example `AC-01`). It represents acceptance of the complete outcome described by that group.
2. **Granular sub-gate checkboxes** — the individually executable/verifiable requirements beneath that group (for example `AC-01.1`, `AC-01.2`). Each has its own pass condition and evidence requirement.

These checkboxes are not interchangeable with child-issue status checkboxes. Child issue status belongs only in the separate `## Child issues` checklist. Closing a child or merging its PR does not, by itself, accept a granular gate.

**Gateway rule:** a granular sub-gate is checked only when its acceptance condition is met and its required evidence is recorded as `VERIFIED` in the issue description's `## Live granular acceptance-gate progress` section. The group checkbox is checked only when every required in-scope sub-gate beneath it is VERIFIED and the group-level outcome has itself been reviewed and accepted. If any required sub-gate is unverified, blocked, pending, or not started, the group remains unchecked. A specification being written or implementation being authored is not acceptance.

**Record ownership:** the issue body contains both the stable acceptance contract (group/sub-gate IDs, wording and pass conditions) and the mutable execution record in its `## Live granular acceptance-gate progress` section (status, exact evidence, blockers, approved N/A/deferred dispositions, overall meter and per-group totals). Keep the Acceptance criteria and progress sections synchronized in the same work session. Do not create a separate progress comment for gate status or evidence. Only VERIFIED granular execution gates with required evidence count toward completion; recalculate the denominator whenever gates are added, split, merged or formally retired. Exclude reporting-governance gates from their own meter.



### Acceptance-criteria checkbox synchronisation and closure gate (mandatory)

The Acceptance criteria checklist and live progress dashboard are separate views of the same acceptance contract. Keep them synchronised throughout execution, not merely at closure.

- Whenever gate evidence or disposition changes, update its AC checkbox and progress row in the same work session. Check a granular gate only when it is VERIFIED with required evidence. Check a group only when all required in-scope sub-gates are VERIFIED and the group outcome is reviewed and accepted.
- Before marking implementation complete or closing an issue, compare every group and granular checkbox against its progress row and evidence. Tick every verified and accepted criterion; leave incomplete, blocked, pending, deferred or unsupported criteria unchecked and explain their disposition. A VERIFIED row with an unchecked corresponding AC checkbox is a documentation defect that must be corrected.
- Do not infer acceptance from a merged PR, closed child issue, unrelated passing CI, progress percentage or closure status. Never tick deferred or excluded criteria as complete.
- Reconcile the separate Child issues checklist independently: check a child only when it is closed and its immediate parent has reviewed and accepted its deliverable. Do not confuse child-status checkboxes with AC checkboxes.
- Re-fetch the updated issue and inspect the final Markdown. Confirm the AC checkboxes, progress evidence, current status, closure summary and parent child checklist agree. If any mismatch remains, do not declare closure complete.

This gate applies to substantial issues with a progress dashboard and small issues without one. The progress table alone is never proof that the visible acceptance checklist has been maintained.
**Status/checkbox separation:** statuses such as NOT STARTED, IN PROGRESS, IMPLEMENTED / UNVERIFIED, VERIFICATION PENDING and BLOCKED belong in the dashboard. They do not create partially checked acceptance boxes. Where implementation and runtime assurance differ, use separate granular gates. A gate is not VERIFIED merely because code or tests were authored, a PR was reviewed/merged, or a child issue was closed.

### Evidence format
For each verified gate, record exact commit SHA, command/workflow and run URL, platform/runtime where relevant, result, relevant tests, and limitations/skips/residual risks. If not executed, say **authored, not executed**. If execution is unavailable, say so and leave the gate unverified.

## 5. Child issue management

Parent register example:

| Child | Deliverable | Depends on | Status | Complete |
|---|---|---|---|---|
| #123 | Platform-specific verifier | — | Verified | [x] |

Rules:
- Link child by number and descriptive title.
- Keep completion unchecked until the child is closed **and** its parent-relevant deliverable is reviewed/accepted.
- Closing a child does not automatically complete a parent gate.
- Reopen/update a child if evidence is invalidated.
- Record dependency order explicitly; do not infer it from issue numbers.
- Do not duplicate the child's full acceptance checklist in the parent.
- If none are warranted, state: No child issues; work remains cohesive in this issue.

When creating or discovering a child, update the parent's complete nested `## Child issues` checklist in the same work session.

## 6. PR, commit and related-issue linkage

Maintain a PR register with PR/title/link, branch/base relationship for stacked PRs, scope contributed, state, latest relevant head SHA, CI/review evidence and remaining acceptance gates.

For stacked PRs, state merge order and base relationship. Never call code merged when it exists only on an open PR branch.

Type relationships explicitly:
- Parent of / child of
- Blocks / blocked by
- Depends on
- Related to
- Duplicate of
- Supersedes / superseded by

Avoid undifferentiated lists of issue numbers; explain why each relationship matters.

## 7. Technical and domain explanation

When substantial explanation is needed, create/update a canonical document in the appropriate devdocs domain (for example security, architecture, testing or plans). The issue contains a short orientation and link; it does not reproduce the whole document.

The technical document should include, as applicable: domain concepts and invariants; architecture and trust boundaries; source paths/symbols and relevant line ranges/commit refs; data flows, lifecycle and failure modes; assumptions and constraints; alternatives and rationale; decisions and unresolved questions; test strategy and operational verification; primary sources/standards/upstream documentation; issue/PR links; residual risks and limitations.

Cite sources precisely. Distinguish repository facts from assumptions, proposals and external claims. Keep the technical document synchronized when implementation invalidates its explanation.

## 8. Update log: decisions, not every keystroke

Each concise dated entry records what materially changed, why (finding, decision, implementation, review or test result), links to PR/commit/child/document, and whether acceptance status changed.

Do not append a multi-page checkpoint after every tool call. Update the relevant section in place, then add one concise log entry. Preserve important historical decisions in the technical document or PR discussion, not repeated snapshots in the issue body.

### Existing-issue entry rule
 Whenever asked to fix an existing issue, first inspect it and bring it into the current issue standard before implementation. This includes hierarchical acceptance criteria with parent/sub-gate checkboxes, a clear implementation-versus-verification status, dependency order, and a maintained progress dashboard when the issue is substantial. Preserve stable IDs and valid evidence. Evaluate whether independent child issues are warranted. If the issue is large but cohesive and cannot reasonably be split into children, tell the user and request explicit progression authorisation using **“Progress this issue by at least 8 acceptance gates.”** Do not assume the user intended a multi-gate batch merely by saying “fix issue”.

## 9. AI agent execution protocol

### Mandatory gate-by-gate update and resolution loop

Follow this exact loop whenever you update or resolve an issue:

1. **Upgrade and save first.** Read the live issue, checkboxes, linked PRs, and parent checklist. Save the full standard on GitHub first.
2. **Work to eligible gates under the declared dependency graph.** Read every `AC-XX` group and `AC-XX.Y` sub-gate. Follow `## Acceptance execution order` and its direct prerequisites, parallel groups and integration barriers, or the user's explicitly requested traversal where compatible with dependencies. Do not skip prerequisites or assume a gate passed.
3. **Update after each gate before continuing.** After a gate passes with real execution evidence, update GitHub before the next gate:
   - Tick `- [x]` on the passed sub-gate in `## Acceptance criteria` with an inline evidence note.
   - Tick `- [x]` on the parent `AC-XX` group after all required sub-gates pass and are accepted.
   - Recalculate `## Live granular acceptance-gate progress` (count, percentage, 20-cell bar, groups, per-gate rows, and history).
   - Refresh `## Current status`, `## Work plan / next actions`, `## PR / commit register`, `## Evidence / verification`, and `## Update log`.
4. **Run the pre-closure check.** Confirm all linked PRs are merged and green. Confirm all passed gates are ticked. Remove stale pending text. Never close while a follow-up PR is open or failing.
5. **State a proper completion reason.** Record an explicit **Completion reason** in `## Closure summary — YYYY-MM-DD` and the closure comment. Match the GitHub close state (`completed` or `not_planned`).
6. **Reconcile parent checklists after acceptance.** Tick `- [x]` in the parent `## Child issues` list only after closure and acceptance. Untick it immediately if you reopen the issue.

### Detailed execution steps

1. **Read before acting:** Fetch the complete issue, its ancestors, relevant children, linked PRs, technical documents and current source at exact refs. Do not rely on stale chat summaries when GitHub can be checked. Follow section 2.4's parent-first, depth-first sequence; after each completed child, update/reassess its immediate parent, report, and wait for “continue” before the next sibling.
2. **Classify:** Confirm standalone/parent/child role, scope, dependencies, risk and whether existing issues already cover the finding.
3. **Baseline:** Record branch/PR state, source commit, relevant tests and known failures. Do not claim a clean baseline without checking.
4. **Plan:** Keep next actions concise. Create children only under section 2.3.
5. **Implement:** Work in coherent, reviewable slices. Separate unrelated fixes. Add tests for invariants and regressions.
6. **Document:** Update canonical domain documents in the same workstream. For security findings, follow the security-hardening skill and update both subsystem and global security documents.
7. **Verify:** Run focused tests first, then required integration/full/platform checks. Record exact evidence. If execution is unavailable, leave the gate unverified.
8. **Synchronize GitHub:** Update acceptance status, child-issues checklist, PR register and update log when material progress occurs. Update parent and child together when relationships/status change.
9. **Review before closure:** Compare every criterion with code, docs and evidence. Resolve/disposition children and dependencies. Do not close on implementation alone.
10. **Report:** State what changed, what actually passed, what remains, links/SHAs and next action. Do not narrate tool calls or claim failed actions succeeded.

### Execution ownership and environment boundary

Before asking the user to perform work, establish that the required action cannot be completed with the capabilities actually available in the current agent session. Repository read/write access does not imply a local execution environment; access to source code does not imply access to the user's filesystem, databases, devices or operating-system-specific behaviour. Reassess capabilities in each session rather than relying on previous sessions.

Classify each action before proceeding:

- **Assistant-owned:** Perform directly when tools permit: inspect repository files and history; search and edit source, tests and documentation; review diffs; create or update branches, commits, issues and PRs; analyse logs and test output; maintain progress/evidence records.
- **User-owned:** Request user action only when it requires an unavailable capability or environment: execute commands in the user's local checkout; access local-only files/databases/services; reproduce a condition on the user's machine; or verify platform/device behaviour that the agent cannot exercise.
- **Shared:** The agent prepares the exact, minimal command/action and identifies its required branch/commit and prerequisites; the user executes it and returns the result; the agent analyses the evidence and completes all follow-up work available through its tools.

A user handoff must state why the agent cannot perform the action, why the user's environment is material, exactly what to run/do, the expected branch or commit, and what output to return. Do not ask the user to read or modify repository content the agent can access directly. Prefer direct agent execution whenever a suitable execution environment exists. Never imply that authored tests were run or that a platform-specific result was established without execution evidence.

After receiving user output, the agent owns interpretation, acceptance-gate assessment, repository updates, issue/PR maintenance and the next available steps. Do not transfer administrative follow-through to the user. Keep these states distinct in reports:

- **Implemented:** the change has been made.
- **Reviewed:** the relevant change has been inspected.
- **Executed:** the command/check actually ran, with its environment and result known.
- **Verified:** the required acceptance condition is supported by the execution evidence.

Implementation or review alone must not be described as execution or verification.

### Agent progress report
- **Completed:** deliverable and paths/PR/commit.
- **Verified:** exact tests/commands/environment and result.
- **Not verified:** authored/implemented work awaiting execution/evidence.
- **Blocked:** blocker and action needed.
- **Next:** one to three concrete actions.

## 10. Issue closure and reopening

Close only when every issue-level criterion is verified or explicitly dispositioned with maintainer agreement; required children and parent integration criteria are complete; required PRs are merged (unless the issue explicitly tracks an external deliverable); documentation/cross-links are current; evidence is recorded; and residual limitations are accepted and stated.

**Immediate parent checklist update after closure (mandatory):** If the closed issue has a parent, immediately go to that parent issue after closure and deliverable acceptance and tick `- [x]` next to the closed child in the parent's `## Child issues` section (plus any ancestor checklist that lists it). A parent acceptance comment alone is not sufficient. Never start a sibling or next issue until the parent's `## Child issues` checklist is updated on GitHub.

### 10.1 Mandatory durable closure summary

Before changing an issue to Closed, add or update exactly one clearly titled `## Closure summary — YYYY-MM-DD` section in the issue body. A closure comment, update-log entry, green progress meter, list of PR links or statement that all gates passed is not a substitute. The summary is the reader-facing explanation of **what was actually done to resolve this issue** and must stand on its own without requiring the reader to reconstruct the fix from linked issues or commits.

Use these required subsections, in this order. **Do not number the subsection headings or prefix them with ordinal numbers.** Use the descriptive headings exactly as shown:

- **Disposition, completion reason, and completed scope** — state an explicit **Completion reason**. Use one canonical category: `Completed — all acceptance criteria met`, `Completed with approved scope exclusions`, `Not planned / wontfix — [approved reason]`, `Superseded by #N`, or `Duplicate of #N`. State the matching GitHub close state (`completed` or `not_planned`). Explain why evidence or maintainer approval supports that reason. List the completed criteria, deliverables, and final gate counts. Identify any dispositioned criteria and who accepted them.
- **True issue / root cause** — explain the actual defect, missing capability, unsafe condition or unresolved design question. Describe the relevant before-state and why it failed or was insufficient. For design/investigation-only issues, state that no implementation was intended and explain the decision or contract established.
- **What was delivered (the fix)** — describe the concrete changes, not merely the PR titles. State the resulting behaviour or system contract and how it differs from the before-state. Identify the important source, migration, test and documentation paths/components; explain the purpose of each coherent change. For a verification-only issue, state what was inspected, which gaps were found, what corrective changes (if any) were made, and what was affirmatively verified. For a design-only issue, name the decisions/contracts and downstream implementation boundaries established. Do not claim a test, code change, document or behaviour that was not delivered.
- **What was tested / verification evidence** — name exact automated tests and scenarios, exact commands or CI workflow/run links, environment/platform, pass/fail/skip totals, tested commit SHA(s), and relevant manual/platform verification. Distinguish authored tests from executed tests, PR-head evidence from merge-commit evidence, and CI from local/platform execution. State material coverage limits.
- **Merged PRs and dependencies** — link each material merged PR and its resulting commit; identify accepted prerequisite/child issues and their ownership relationship. Do not imply a dependency was implemented by this issue when it was delivered elsewhere.
- **Deferred/excluded work, residual risks and follow-ups** — list every material exclusion, unchecked/deferred criterion, known limitation, unresolved risk and follow-up issue/link. Explain why each does not prevent closure of this issue's bounded scope. If none, say so explicitly.
- **Final state** — state what is now true, what work owned by this issue remains (normally none), and whether any receiving-parent acceptance was obtained. Never imply a parent or separate issue is complete merely because this issue closed.

The "What was delivered" subsection is the central completion explanation. It must answer, in plain language: **What did we change, where did we change it, what does it do now, and how does that fix the root cause?** A reader should be able to understand the actual fix from the issue body without opening every PR. Use concrete paths, components, migrations, API boundaries and test names where relevant; avoid vague wording such as "security hardened", "tests added", "documentation updated" or "implemented the feature" without the specifics.

Place the closure summary after the live execution/evidence sections and before any final update-log appendix, or at the end of the issue body if that better preserves an existing canonical body. Keep one summary only; update it in place if closure facts change. Reconcile Current status, work plan, acceptance checkboxes/dashboard, child checklist, PR/commit register and Evidence / verification so they agree with it. Older progress entries may remain only as clearly historical records.

### 10.2 Closure comment

The closure comment supplements the body summary. Point to `## Closure summary` and state **Completion reason** (matching `completed` or `not_planned`), **True Issue / Root Cause**, **What Was Fixed**, **What Was Tested**, and exact **Commit(s)**. Never use a one-liner or bare SHA.

### 10.3 Reopening

Reopen when new evidence invalidates a criterion, the delivered fix regresses, or the closure summary materially misstates the actual outcome. Preserve the original closure summary as historical context only when a new dated summary clearly supersedes it.

## 11. Anti-patterns

Do not append unbounded ledgers/source transcripts/repeated snapshots; mark test-authoring as execution; tick a parent child-checkbox merely because a PR exists; create a child for every sub-step; duplicate existing issues; bury the outcome under history; put speculative implementation details in acceptance criteria; mix unrelated bugs without a dependency reason; claim platform assurance from mocked tests; or close because all visible boxes were mechanically checked.

## 12. Maintenance

Update this standard when workflow, agent capabilities or repository conventions change. Keep the companion template and github-issue-triage skill aligned. Issues should link here rather than duplicate this standard.


### Whole-issue readability and structure review on every update (mandatory)

Before **every** edit to a GitHub issue body, inspect the **entire live issue**, not only the sentence, table cell or section that prompted the update. This applies to progress updates, evidence changes, scope/acceptance changes, dependency and child-checklist maintenance, PR registers, closure preparation and ordinary documentation corrections.

Review the issue as a reader sees it in GitHub:

- **Canonical structure:** metadata table is first; applicable sections follow the prescribed order; heading levels are consistent; no duplicated or misplaced sections.
- **Readability:** paragraphs express one coherent point and are short enough to scan; multi-topic explanations are divided into descriptive subheadings, short paragraphs or bullets; lists have clear grouping and indentation.
- **Tables:** use tables for compact, genuinely tabular information. Do not force long explanations, multiple actions, dense evidence or multi-line prose into wide tables. Convert those sections into descriptive headings and bullets, or a short table with supporting detail below it.
- **Information architecture:** separate purpose, scope, decisions, current status, next actions, acceptance criteria, gate evidence, dependencies, related work and historical notes. Put each fact in its authoritative section; avoid duplicated explanations and repeated link chains.
- **Consistency and preservation:** check that titles, metadata, labels, parent/child relationships, acceptance IDs, checkboxes, progress totals, statuses, PR/commit state, evidence and update history agree. Preserve exact meaning, scope, ownership, links, technical detail and evidence when restructuring. Do not silently weaken, remove, reclassify or mark work complete.
- **Language and rendering:** use descriptive headings and link labels, consistent terminology, valid Markdown, readable code spans/fences and no malformed tables or accidental raw markup.

If any part of the issue is hard to scan, structurally inconsistent, overly dense, repetitive or malformed, **repair it as part of the same update**. Do not merely append a readable paragraph to an otherwise unreadable issue or leave neighbouring dense content untouched. Prefer small structural repairs that improve the whole issue without unnecessary cosmetic churn. For wide tables, move long prose into per-topic headings and bullets while retaining concise comparison tables only where they add value.

After saving, fetch the complete issue again and inspect the whole updated body. Confirm that the requested change is present, the issue remains canonical and readable from top to bottom, and no scope, evidence, acceptance, status or ownership information was lost or made contradictory. Treat this whole-issue review as a required part of issue maintenance, not optional polish.

## 13. Live granular acceptance-gate progress section

For a substantial issue with hierarchical or multiple granular acceptance gates, the **live progress dashboard is a first-class section in the main issue description**, not a GitHub comment.

- Place `## Live granular acceptance-gate progress` immediately after `## Acceptance execution order` and before `## Current status`. This placement is mandatory in the canonical issue-section order.
- Keep stable group/sub-gate IDs, wording and pass conditions in Acceptance criteria. Keep mutable execution state in this progress section: every gate's current status, exact evidence or remaining action, blockers, approved N/A/deferred dispositions, overall meter, accepted-group count, per-group totals and concise dated update history.
- Update this section in place as implementation, review, tests, CI, platform evidence and dependencies progress. Do not append repeated snapshots or create a separate progress comment for the same information.
- Use stable status vocabulary: Not started, In progress, Implemented / unverified, Verification pending, Verified, Blocked, and N/A (approved).
- Mark a gate Verified only when its criterion's required evidence is recorded here. A code change, authored test, open PR, merged PR without required validation, or unrelated/older workflow run is not verification.
- If criterion wording or scope changes, update Acceptance criteria and this progress section in the same work session. If a gate is split, merged or removed, preserve traceability by recording the old ID and its disposition in the update history.
- Keep Current status concise and refer readers to this section rather than duplicating its gate table or evidence.
- For small/simple issues without a substantial granular dashboard, keep concise progress in the appropriate existing issue-description section; do not create a progress comment as a substitute.

The issue description is the single authoritative record for both the acceptance contract and its live execution status/evidence. Comments may be used for discussion or milestone announcements, but never as the canonical gate dashboard.

## 14. Readable acceptance criteria and dependency references

Acceptance criteria must be easy to scan in GitHub's rendered issue view. Do not repeat a long dependency explanation, a chain of linked issue titles, or the same reference block in every sub-gate.

- **Keep each gate focused:** Give each acceptance gate a short, outcome-oriented title and a concise, testable criterion. Put detailed rationale and implementation context in the technical explanation or work plan, not in every gate.
- **Use the six-part structure consistently:** Every independently actionable acceptance criterion and granular sub-gate must use the numbered **Objective**, **Bounded scope**, **Dependencies**, **Verification**, **Required evidence**, and **Required documentation updates** points defined in section 4. Keep each point concise; use `None` with a reason where genuinely inapplicable. A shared parent context may be referenced by AC ID, but do not omit a point or lose the gate's own pass conditions. Distinguish the verification method from the evidence artefacts retained to prove the result. All six points are mandatory; add further numbered or clearly labelled points whenever needed to clarify requirements, constraints, expected behaviour, edge cases, sequencing, exclusions, ownership boundaries or other instructions. Keep all six standard points in their prescribed order; do not force material detail into an unsuitable heading or omit it to preserve an exact six-point count. Clarity, completeness and testability take precedence over a fixed point count.
- **Separate cross-cutting context from gate wording:** When several gates share the same dependencies or constraints, state those once in a short context paragraph beneath the parent acceptance group.
- **Use a bulleted dependency/reference list:** Group related issues by workstream. Use short descriptive labels and link each issue once, rather than embedding a long sequence of links in prose or repeating it across multiple criteria. For example:
  - **Storage containment and race safety:** #672, #673.
  - **Deletion cleanup lifecycle:** #656, #657, #659, #661.
  - **Path-generation fencing:** #783.
- **Make the boundary explicit once:** State what the active issue must review or integrate, and what guarantees remain owned by dependency issues. Do not create parallel mechanisms or claim another issue's guarantees.
- **Keep sub-gates independent:** Each sub-gate should describe only its own implementation, failure handling, regression, or verification obligation. Refer back to the parent group's shared context instead of copying it into every sub-gate.
- **Avoid link overload:** Prefer one link per issue in a compact reference list. Do not use raw URLs or repeat full issue titles when a short linked issue number is sufficient.
- **Issue/PR reference density:** A sentence must not reference more than **two distinct issues and/or pull requests in total**. When three or more issue/PR references are needed, convert the references into a grouped, bulleted or numbered list. Introduce the list with a short sentence that explains the relationship or grouping; use one reference per list item where practical, with a concise descriptive label. Do not evade this rule by joining several references with commas, semicolons, slashes or parentheses. Apply it throughout issue bodies, comments, PR descriptions, technical documentation and AI-generated status reports. Preserve every required link and relationship; the rule changes presentation, not traceability.
- **Preserve traceability:** Shortening wording must not remove a dependency, ownership boundary, exclusion, or acceptance obligation. If a reference is needed for navigation, retain the link in the shared reference list.

When revising an existing issue, preserve stable AC IDs and evidence. Reformat the relevant parent group and its live progress dashboard together; do not rewrite unrelated acceptance groups merely to normalize style.


## 15. Evidence-based completion progress meter

For issues with a `## Live granular acceptance-gate progress` section, show the overall completion meter prominently at the top of that section, and include the meter contract in the issue's acceptance criteria. For smaller issues without a separate progress section, include a concise verified/total percentage in Current status when multiple acceptance gates exist.

- **Numerator:** Count only granular execution gates marked VERIFIED with required evidence recorded. Authored code/tests, IMPLEMENTED / UNVERIFIED, VERIFICATION PENDING, BLOCKED and NOT STARTED do not count.
- **Denominator:** Count all current eligible execution sub-gates. Recalculate whenever gates are added, split, merged or formally retired; preserve stable IDs and record dispositions.
- **N/A:** Exclude a gate only after explicit maintainer-approved disposition; otherwise it remains incomplete.
- **Self-reference:** Exclude the acceptance gates that define or maintain the reporting mechanism itself from its own numerator and denominator; state this explicitly in the issue.
- **Display:** Show exact verified/eligible-total, percentage to one decimal place, and a 20-cell Unicode block meter on its own line near the top of the dashboard. Put the exact count and percentage immediately adjacent to the bar. Also show accepted-groups/total-groups and verified/eligible-total plus percentage for every parent AC group, including groups with zero verified gates. Recalculate all figures from the current gate table on every update; do not estimate.

Example (illustrative only; calculate the actual bar and figures from live gate states):

```text
5 / 102 VERIFIED · 4.9%
`█░░░░░░░░░░░░░░░░░░░`
Accepted groups: 1 / 14
```

- **GitHub rendering limitation / best available presentation:** GitHub issue descriptions and comments support Markdown, not arbitrary HTML/CSS or a native progress-bar widget. Do not promise a coloured, proportional, graphical progress bar. The best reliable presentation available directly in an issue description is a plain Unicode block meter (for example, `█░░░░░░░░░░░░░░░░░░░`) displayed on its own line in inline code or a fenced code block, followed by a clearly formatted verified/total count and percentage. Put this presentation near the top of the **Live granular acceptance-gate progress** section. Keep the per-group and per-gate evidence tables in that section. This is the canonical GitHub-native format; do not introduce image-generated bars, external widgets or fragile HTML solely to imitate a graphical meter.
- **Consistency:** Keep acceptance criteria, dashboard, canonical standard, AI instructions, AGENTS.md, issue template and triage skill aligned. Reconcile displayed figures against the gate table whenever updating.
- **No false progress:** A group is complete only when all eligible sub-gates are VERIFIED and its parent outcome is satisfied. The visual meter never replaces gate-level statuses/evidence or parent acceptance.
