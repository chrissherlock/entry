# Entry — Agent & Architectural Rules

These rules are mandatory for all coding, UI, API, and documentation work in this repository.

## 1. No Shared Accounts in Bookkeeping Systems (Strict Rule)
- **Never design, create, suggest, or pre-fill shared accounts** inside any bookkeeping system. Every bookkeeping system user MUST represent a single, named individual (e.g., `chris`, `alex.smith`) so every journal entry, approval, reconciliation, and administrative action in the Audit Trail is strictly attributable to one real person.
- **No generic shared usernames or shared passwords:** Do not pre-fill generic usernames like `admin` or shared passwords like `dev-sandbox-pass` in user-facing forms or wizards. Each individual user and each environment (`DEV`, `TEST`, `PROD`) must have its own distinct credentials.
- **Disable, never delete:** User accounts in bookkeeping systems must be disabled (never deleted) so historical foreign keys and audit logs remain permanently intact.
- **Personal details vs. credentials:** Keep personal details (all structured name fields visible, plus a separately stored `email` address), appearance (`theme`), and account credentials/roles (`username`, Operational Duty, Administrative Duty) visually and structurally separated.

## 2. Separation of Duties (Operational Duty vs. Administrative Duty)
- Bookkeeping systems have **no "Master Admin" in operations**. Every account uses explicit **Operational Duty** (day-to-day bookkeeping) and/or **Administrative Duty** (system settings, users, roles, audit trail) with separate passwords and duty-scoped sessions.
- **Password changes:** Never use inline "leave blank to keep" password fields in Edit User forms. Always prompt for password changes in an explicit modal dialog that clearly displays the **User**, **Duty**, and **Role** being updated.

## 3. Environment & Migration Governance (`DEV`, `TEST`, `PROD`)
- **Allowed configuration migrations:** `DEV ↔ TEST`, `TEST ↔ PROD` (gated by explicit `Verify in TEST ✓` sign-off), and `PROD → DEV`. Direct `DEV → PROD` without TEST verification is strictly forbidden.
- **Unmasked data cloning:** Cloning without de-identification (`full_unmasked`) must never be the default, must require an explicit confirmation modal in the UI and `confirmUnmaskedData: true` on the API, and must be permanently audited across Catalog, Source, and Target audit logs.
- **User migration onboarding:** Migrations/clones must allow choosing which individual users to migrate, support migrating their password with a forced password change on first sign-in, and support disabling migrated users until confirmed by an existing Admin in the target system.

## 4. Bug-Fix Commits & GitHub Issue Closure Hygiene (Strict Rule)
- **One commit per bug fix (when possible):** Commit each bug fix separately rather than bundling unrelated bug fixes into a single commit, so each fix can be reviewed, traced, or reverted independently.
- **Structured bug-fix commit messages:** Every bug-fix commit message must include a clear subject line referencing the issue (`#N`) and a descriptive body with explicit sections:
  1. **True Issue / Root Cause** — what the underlying problem actually was and why it happened,
  2. **Fix** — what was changed and where, and
  3. **Tests & Verification** — what automated tests were written/updated (file paths and scenarios covered) and the test run results.
- **Consolidated GitHub issue closure wrap-up (mandatory):** Before closing an issue, update the issue body with a clearly titled `## Closure summary — YYYY-MM-DD` section. A closure comment alone is not sufficient. The consolidated wrap-up must record the disposition and completed scope/acceptance criteria; **True Issue / Root Cause**; **What Was Delivered**; **What Was Tested / Verification Evidence** (exact commands or CI runs, environment/platform, results, and verified commit SHA(s)); merged PRs and dependencies; and all deferred or excluded criteria, residual risks, limitations, and follow-up issue links. State explicitly why deferred work does not prevent closure of the current issue's defined scope. Do not claim deferred work as complete.
- **Single maintained progress comment (mandatory):** When an issue uses a consolidated progress/dashboard comment, update that existing comment in place whenever implementation, tests, CI, review, dependencies, or acceptance status materially changes. Do not create additional progress comments. If acceptance-gate wording or scope changes, update the issue description and the existing progress comment in the same work session so the source of truth and dashboard remain synchronized. Keep the comment's maintenance instruction explicit and preserve its history/table as appropriate; do not append duplicate progress snapshots as new comments.
- **Reconcile the issue before closure:** Update current status, progress meters, acceptance summaries, work plans/next actions, child-issue/dependency registers, and PR/commit registers so the live sections agree with the closure summary. Retain earlier snapshots only when clearly labelled as historical.
- **Structured GitHub issue closure comments:** Every GitHub issue closure comment (never a one-liner or bare SHA) must be clear and human-readable and explicitly cover all four items:
  1. **True Issue / Root Cause** — what the actual underlying issue was,
  2. **What Was Fixed** — the concrete changes made,
  3. **What Was Tested** — the tests written/updated and verification results, and
  4. **Commit(s)** — the exact commit SHA(s) that did the work.
  The comment should point readers to the consolidated closure section in the issue body; it supplements and never substitutes for that durable wrap-up.

## 5. Entry as Financial Authority (Ecosystem & Integration Boundary Rule)
- **Single Financial Authority:** Follow [devdocs/architecture/entry-financial-authority.md](devdocs/architecture/entry-financial-authority.md) for all roadmap planning, issue triage, and module design. Operational systems (Sales, Purchasing, Inventory, Payroll, Projects, Banking, CRM, Leasing, or other specialised apps) may own their operational records, but **Entry owns all financial consequences** (double-entry posting, sub-ledgers, tax, periods, controls, and audit trails).
- **No duplicated accounting or direct DB writes:** External or satellite applications must submit business intent/events over versioned `/api/v1/*` APIs (`POST /api/v1/accounting/commands` or `POST /api/v1/ledger-events`) with `Idempotency-Key`, `X-Module-Guid`, and correlation IDs and consume committed facts from the transactional outbox—never write directly to Entry's SQLite databases or duplicate Entry's accounting/tax rules.
- **Control Account Integrity (`ADR-0006`):** Control accounts (`is_control_account = 1`, owned by a module such as `entry.lease`) must never be casually mutated via manual UI/import postings or cross-module API calls. Respect `validateControlAccountLines`, `assertReversalOrigin`, Admin Duty configuration locks, and `books:control_account_override` governance on all ledger mutations.

### Module ownership and extraction review (ADR-0008)

Before adding a module or moving a capability between Books and a satellite, apply the capability-placement criteria in [ADR-0008](docs/adr/0008-cross-module-domain-ownership-matrix.md) and update the canonical ownership matrix. The proposal/PR must identify:

- the exact operational records and state transitions owned by the capability;
- why it is Books-native, satellite-owned, or a shared platform service (a separate UI, route, database, or team is not sufficient justification);
- one canonical writer, canonical module ID and compatibility aliases, plus read-only consumers;
- the Books accounting-policy/journal owner, control-account relationship and command/event/API boundary;
- reconciliation, correction/reversal, audit and retention responsibilities;
- cross-store transaction/failure semantics and, for extraction/reintegration, migration, cutover, rollback and legacy-retirement evidence.

Never let a satellite write Books tables or maintain an authoritative GL balance. Where a workflow crosses the boundary, make the hand-off explicit and test idempotency, rejection, retry and correction behaviour.

## 6. Incremental Development, Atomic Commits & Layered Testing Cadence (Strict Rule)
- **Small, testable units of work → Unit tests:** Break feature and module work into small, single-responsibility commits (e.g., schema/migration, pure calculation/validation helper, repository/service method). Every small commit must include fast, isolated unit tests (`node --test`, `:memory:` SQLite or pure functions) verifying its invariants and edge cases before moving to the next unit.
- **Larger feature slices → Integration tests:** As small units compose into a working feature slice (e.g., service + HTTP controller + auth/idempotency + persistence), add integration tests exercising the slice end-to-end across routes, permissions, and SQLite.
- **Full module completion → Cross-module & release-gate tests:** When feature slices assemble into a complete module, add cross-module contract tests (outbox delivery to `Entry.Books`, control-account tie-out, and `npm run test:accounting` / `npm run check:compatibility` / `npm test`).
- **Archive completed plans:** Once a plan or specification in `devdocs/plans/` has been implemented in full (and verified by tests), archive it by moving it into `devdocs/plans/completed/` (`git mv devdocs/plans/<plan>.md devdocs/plans/completed/`).
- **Canonical test-design method:** Follow [devdocs/testing/test-methodology.md](devdocs/testing/test-methodology.md) for invariant-first test planning, boundary selection, independent expected results, accounting precision, fixture/resource lifecycle, regression evidence and PR verification. `devdocs/testing/test-architecture.md` remains authoritative for test classification and placement.

## 7. UX Architecture, Permission-Composed UI & Quality Standards
- **Authoritative References:** Follow [docs/specs/entry-ux-architecture-spec.md](docs/specs/entry-ux-architecture-spec.md), [devdocs/plans/2026-12-16-entry-ux-consolidation-usability-plan.md](devdocs/plans/2026-12-16-entry-ux-consolidation-usability-plan.md), and `.agent/skills/entry-ux-standards/SKILL.md` for all UI, navigation, auth, workbench, and permission changes.
- **"Even Over" Priority Order:** Resolve UI trade-offs strictly as: **Financial safety** > **Clarity** > **Explicitness** > **Daily operator speed**.
- **16 Canonical Screens & Strict Security-Plane Separation:** Keep **Unauthenticated Auth Shell** (centered `400–440 px` card, stripped navigation, pre-auth non-PROD amber strip, password-manager & `role="alert"` hygiene), **14 Tenant Authenticated Screens** (Home Workbench, 12 Module Workbenches, Tenant Settings / IAM), and **Platform Catalog Administration Console** (`systems.html`, `catalog.db`, `ADR-0005`/`ADR-0021`/`ADR-0022`) strictly isolated. Never mount Catalog Admin inside a tenant sidebar or expose tenant ledger contents inside Catalog Admin.
- **Permission-Composed, Not Persona-Hardcoded:** Never branch frontend chrome on hardcoded role names. Derive navigation, landing tabs, action bars, and handoffs from `GET /api/v1/me/capabilities` backed by `src/models/auth/permission-graph.js` ($G_{dep}$ + $G_{sod}$). Empty slots collapse completely; zero-permission users see a calm fallback state.
- **Adding a New Permission:** Register every new capability in `src/models/auth/permission-graph.js` using canonical `module:resource:action` grammar with required `kind`, `controlRole`, `uiSlots` (or `backendOnly: true`), and `RESOURCES` foreign-key references for automatic `:lookup` inheritance (see [docs/guides/permission-graph-and-capabilities.md](docs/guides/permission-graph-and-capabilities.md)). Validate every change with `node --test test/unit/auth/permission-graph.test.js test/architecture/ux/ui-capability-fuzz.test.js`.
- **Anti-SAP, Form Safety & Destructive Hierarchy:** Never render unwired chrome or raw outbox sync buttons on operational workbenches (gate diagnostics to `Admin Duty`). Never pre-fill financially risky defaults (e.g., fixed-asset disposal proceeds, tax overrides, release bank accounts). Replace `window.confirm()` on consequential actions with a **Review-Before-Commit** drawer showing affected records, totals, reversibility, and resulting `Entry.Books` `Dr / Cr` lines (`Cancel` as safe default; solid red reserved strictly for the final drawer confirmation).
- **Accessibility, Light/Dark Parity & Strict CSP:** Target WCAG 2.2 Level AA conformance **while preserving** Entry's existing Level AAA design targets (`>= 7:1` contrast in **both Light and Dark themes**, `>= 44×44 px` primary interactive hit targets, skip links, and `prefers-reduced-motion` per [docs/specs/accessibility-audit.md](docs/specs/accessibility-audit.md)). Use upfront HSL 100–900 scales (no `#000000`), non-linear spacing (`4–768 px`), fixed `px`/`rem` typography (never `em` font sizing), and strict CSP ([docs/specs/csp-policy.md](docs/specs/csp-policy.md): external ES modules only, zero inline event handlers, explicit HTML escaping).

## GitHub Issue Workflow
- Follow `.agent/skills/github-issue-triage/SKILL.md` for all GitHub issue triage, wave scheduling, batched execution, and label cleanup tasks.


## 8. Security Hardening & Living Documentation (Mandatory)
- **Authoritative skill:** Follow [`.agent/skills/security-hardening/SKILL.md`](.agent/skills/security-hardening/SKILL.md) whenever auditing, implementing, reviewing, testing, or documenting security-relevant work—including security issues discovered incidentally during other tasks.
- **Security documentation, subject to scope control:** Security findings must be recorded in the appropriate security document suite when that documentation work is part of the authorised issue, explicitly requested, or separately approved. Discovering a security finding does not by itself authorise broad document-suite, roadmap, issue, or subsystem-document changes. Follow §9 (Agent Scope Control) first: record the finding and its evidence within the authorised deliverable, assess whether it makes the current task unsafe or invalid, and seek approval before expanding the workstream. If an existing security requirement appears to mandate out-of-scope work, §9 governs the authorisation boundary; do not silently omit a material risk—report it and explain the proposed follow-up.
- **Global record:** Update the global security-surface inventory, risk/workstream register, roadmap/dependencies, audit status, and change log. Record any changed threat assumptions, trust boundaries, architecture decisions, limitations, or residual risks.
- **Subsystem record:** Add source-grounded technical detail, attack preconditions/scenario, impact/severity, existing controls and gaps, mitigation/design, regression tests, exact verification evidence, unresolved questions, and residual risk to the relevant subsystem document. Create a focused document under `devdocs/security/` when warranted; link it from the global programme.
- **Cross-link and reconcile:** Link documents to GitHub issues/PRs and vice versa; reuse existing issues rather than duplicating them. Keep status and acceptance criteria consistent across all records and branches/PRs.
- **No false assurance:** Mark uninspected areas as unaudited. Distinguish proposed, implemented, locally tested, CI-verified and platform-verified controls. Never claim tests or security guarantees without evidence. A security work item is not complete until its relevant document-suite updates and consistency review are complete.


## 9. Agent Scope Control & Delegated Authority (Mandatory for Every Agent)

This section applies to every AI agent, coding agent, automation agent, reviewer and contributor operating in this repository. It governs all task types, including coding, testing, issue management, security work, documentation, planning and release work. It takes precedence over any instruction elsewhere in this repository that could be read as authorising work beyond the user's agreed task scope.

- **Delegated authority, not delegated goal-setting:** An agent is authorised to achieve the requested outcome, not to redefine the task, enlarge its objectives, or assume authority over adjacent work.
- **Establish the boundary before acting:** For a substantive task, identify the requested deliverables, acceptance conditions, blocking dependencies, adjacent findings and deferred work. Keep this assessment concise and proportional; do not create ceremony for trivial tasks.
- **No unilateral scope expansion:** Discovering an adjacent defect, enhancement, architectural opportunity, documentation need, security finding, cleanup opportunity or potential issue does not authorise implementing it, creating issues, changing labels or roadmaps, editing unrelated documents, changing release plans, or initiating another workstream.
- **Three action classes:**
  1. **In scope:** Execute autonomously, including batching related acceptance criteria, implementation, tests and necessary issue/progress maintenance.
  2. **Necessary correction:** Fix a defect directly caused by the current change or genuinely preventing the agreed acceptance conditions. Keep the correction minimal and explain it in the final report.
  3. **Scope expansion:** Anything useful but not necessary for the agreed outcome requires explicit user approval before action. Explain the finding, why it matters, the proposed change and its likely impact; then wait.
- **Proportionate implementation:** Prefer the smallest coherent change that satisfies the task. Do not perform opportunistic refactoring, unrelated cleanup, speculative hardening, broad documentation sweeps or roadmap restructuring.
- **Dependencies are not a blank cheque:** Investigate and resolve genuine blockers. Do not automatically take ownership of separately owned or merely related work. If a dependency is incomplete, explain the blocking relationship and seek direction rather than silently absorbing it.
- **Batch without scope drift:** Work through consecutive in-scope criteria and verification in coherent batches. Do not interrupt for permission between ordinary steps, but do not use batching as a reason to include adjacent work.
- **Risk and safety escalation:** If a discovery materially affects security, data integrity, privacy, irreversible operations, legal/compliance obligations or the validity of acceptance, pause the affected action or closure. Explain the evidence and the minimum safe response. This pause does not authorise unrelated remediation; obtain approval for expanded work unless the correction is directly necessary to make the current change safe.
- **Record without taking ownership:** Report material adjacent findings and recommend a separate issue or follow-up when appropriate. Do not create that issue or alter the roadmap unless requested or approved.
- **Completion boundary:** Once the agreed acceptance conditions are met and the required verification is complete, perform only the close-out work already required by the task (including maintaining the existing issue/progress record and required closure summary), report verified results and limitations, and stop. Do not continue searching for or implementing improvements.
- **Evidence and transparency:** Distinguish verified facts, assumptions, untested areas and recommendations. Never claim completion or assurance without evidence. Report any work that could not be verified.
- **Approval must be explicit:** Silence, broad trust, a request to "continue", or permission to use judgement within the task does not authorise material scope expansion. Ask a concise, specific question before crossing the boundary.

**Default authority:** Autonomous execution within the agreed scope; explicit approval required for material scope expansion. When another repository rule appears to conflict with this boundary, follow this section's authorisation rule and surface the conflict rather than silently expanding scope.
