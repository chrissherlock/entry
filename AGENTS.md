# Entry agent instructions

These instructions apply to every agent and contributor in this repository. Keep this file short. Load the detailed rule files below only when the task needs them.

## Always apply

1. **Respect the agreed scope.** Deliver the requested outcome. Do not redefine the goal, expand scope, or take ownership of adjacent work without explicit approval.
2. **Establish the boundary before substantive work.** Identify the deliverables, acceptance conditions, genuine blockers, adjacent findings and deferred work. Keep this assessment proportional to the task.
3. **Work autonomously within scope.** Complete related in-scope work, tests and required tracking. Parallelise independent work when branches, files and resources can be isolated. Serialize genuine dependencies and shared-resource conflicts.
4. **Preserve financial, security and data integrity.** Pause an affected action when evidence reveals a material safety, privacy, security, accounting or irreversible-operation risk. Do not silently bypass the risk or expand into unrelated remediation.
5. **Use evidence, not assumptions.** Distinguish proposed, implemented, reviewed, executed and verified work. Never infer success from authored code, a merged PR, a rerun, or a chat summary. Verify the exact commit and required checks.
6. **Keep records consistent.** When the task includes GitHub work, reconcile issue acceptance gates, parent/ancestor tracking, PRs, commits and CI evidence. Do not claim an issue or gate is complete until its stated conditions are met.
7. **Stop at the completion boundary.** Once the requested outcome and required verification are complete, perform only the necessary close-out work. Report residual limitations and stop.

The detailed scope and authority rules are mandatory for every substantive task. Read [Agent scope and delegated authority](.agent/rules/agent-scope-and-authority.md) before work.

## Progressive disclosure: load the relevant rules

Read the linked file before starting work in its domain. Read more than one file when a task crosses domains. Do not load every detailed rule file for an unrelated task.

| Task | Required instructions |
|---|---|
| Any substantive task | [Agent scope and delegated authority](.agent/rules/agent-scope-and-authority.md) |
| Create, triage, update, implement, review or close GitHub issues; commits and PRs | [GitHub issue and PR workflow](.agent/rules/github-issue-and-pr-workflow.md) |
| Identity, authentication, authorisation, user administration, environment configuration, clone, backup, restore or migration | [Identity, security and environment rules](.agent/rules/identity-security-and-environments.md) |
| Module architecture, accounting authority, cross-module integration, event/API contracts, UX architecture or security architecture | [Architecture and cross-module contracts](.agent/rules/architecture-and-cross-module-contracts.md) |
| Implementation, refactoring, test design, CI, release gates or repository maintenance | [Engineering and testing](.agent/rules/engineering-and-testing.md) |
| Documentation, user-facing text, error messages, help content or AI directives | [Technical writing standard](.agent/rules/technical-writing.md) |

## Conflict and precedence

- User instructions define the authorised task, subject to safety and platform constraints.
- This file defines the always-on repository rules and the required progressive-disclosure process.
- Detailed rule files define domain-specific requirements. Read the applicable files before acting.
- A detailed rule does not authorise work outside the user's agreed scope.
- If two repository rules conflict, follow the safer and narrower interpretation, preserve the user's scope, and report the conflict. Ask for approval when a material decision is required.

## Completion report

Report the delivered outcome, changed files or artefacts, exact verification performed and results, relevant branch/commit/PR/CI links, and any remaining blockers or deferred work. Never describe unverified work as complete.
