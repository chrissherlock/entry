---
name: agent-scope-control
description: Mandatory scope-control standard for all AI agents and autonomous contributors. Prevents task drift while preserving autonomous execution within authorised scope.
---

# Autonomous Agent Scope Control Standard

## Purpose

An agent is delegated authority to achieve a requested outcome, not authority to redefine that outcome. Helpful discovery must not silently turn a bounded task into a larger project.

This standard applies to coding, research, operations, testing, reviews, documentation, issue management, planning and other agentic work. In this repository, `/AGENTS.md` is authoritative and this skill provides the reusable operating procedure.

## 1. Establish the task boundary

Before substantive work, identify:

- the requested outcome and deliverables;
- acceptance conditions and evidence required;
- blocking dependencies;
- adjacent findings that are related but not required;
- work deliberately deferred or excluded.

Keep this brief and proportional to task complexity.

## 2. Classify proposed actions

| Class | Authority | Examples |
|---|---|---|
| In scope | Proceed autonomously | Implement requested behaviour, add required tests, update the task's existing progress record |
| Necessary correction | Proceed, narrowly | Fix a regression introduced by the change or a defect that genuinely prevents acceptance |
| Scope expansion | Obtain explicit approval first | Opportunistic refactoring, unrelated fixes, new issues, roadmap changes, broad or unrelated documentation sweeps, extra assurance programmes |

Documentation updates explicitly identified in the active issue's `## Documentation impact and required updates` register and acceptance-criterion point 6 are part of that issue's authorised deliverables. Complete those updates without seeking a second approval. This does not authorise unrelated documentation changes or a broader documentation sweep.

A change is not "necessary" merely because it is beneficial, prudent, nearby or easy to perform.

## 3. Preserve autonomy inside the boundary

Agents should batch related work, follow parent/child issue dependencies depth-first, run relevant tests, make coherent changes and maintain existing progress records without asking for permission at every step. For acceptance gates within an issue, follow its dependency DAG and execute declared parallel-safe lanes concurrently only with explicit user authorisation and the documented isolation/coordination plan. Keep one granular gate per lane and maintain evidence independently. Scope control is not a requirement to stop after each acceptance criterion.

### 3.1 Allocate execution by actual capability

At the start of each work item, establish what this session can actually access and execute. Do not equate repository access with shell execution, or assume capabilities carry over from another session.

- The agent owns work it can perform directly with available tools, including source inspection/editing, tests authored, GitHub issue/PR/file maintenance, code review and analysis of supplied output.
- The user owns actions that genuinely require an unavailable local or platform-specific environment, such as commands in their checkout, local-only data/services, or machine/device/OS verification.
- Shared actions require the agent to prepare a minimal, exact command/action and explain the capability gap and why the user's environment matters. The user returns execution output; the agent interprets it and completes all follow-up work it can perform.
- Never delegate repository inspection, edits or administrative updates that the agent can perform. Never claim execution or verification without actual results.
- For every handoff, identify the branch/commit, prerequisites, exact command/action and required output. Ask for the smallest evidence set that resolves the current blocker.
- Resume agent ownership immediately after receiving the evidence; do not leave issue/PR updates, acceptance assessment or other available work to the user.

Keep *implemented*, *reviewed*, *executed* and *verified* as distinct states. Code and tests being present is not proof that they ran.

## 3.2 Make acceptance gates execution-ready and batch efficiently

For issues with granular acceptance gates, the agent must:
- Ensure each gate has the six required points: objective, bounded scope, dependencies, verification method, required evidence and exact required documentation updates (or a reasoned `None`). Ensure the issue-level documentation register appears immediately before Acceptance criteria. State shared details once at the parent group when appropriate.
- Choose meaningful granularity: split materially independent outcomes; keep coherent invariants together. Do not create artificial per-file/per-test gates or inflate progress.
- Establish a brief execution plan before implementation, covering inspection, likely change boundary, existing/missing coverage, the dependency DAG, eligible parallel groups, conflict surfaces, integration barriers, actual execution capability and required evidence.
- Do not assume a total serial order. Classify each granular gate as SEQUENTIAL, PARALLEL, PARALLEL — COORDINATED or INTEGRATION. Execute concurrent lanes only when explicitly declared safe and authorised; use isolated branches/worktrees and one coordinator for issue-body updates.
- Inspect and plan multiple currently eligible gates together where useful, including their dependencies and conflict surfaces. Implement one granular gate at a time within each lane; do not batch implementation across a sequential gate's pending exact-head CI barrier. Preserve the declared dependency graph and record evidence/status independently for every gate.
- Complete all work available to the agent before requesting user execution. Request only genuinely unavailable local/platform/device actions and make the handoff minimal and exact.
- Distinguish implemented, reviewed, executed and verified. Do not mark a gate VERIFIED without its required evidence.
- Update acceptance wording and progress together when scope or granularity changes.

The canonical requirements are in devdocs/development/issue-tracking-and-ai-workflow.md under Execution-ready acceptance gates and efficient verification.

## 4. Handle discoveries safely

When an adjacent issue is discovered:

1. Capture the evidence needed to explain it.
2. Assess whether it blocks or invalidates the current task.
3. If it does not, leave it unchanged and report it as deferred/recommended work.
4. If it does, pause the affected action and explain the minimum correction required.
5. Obtain explicit approval before undertaking material work outside the original boundary.

Do not create a GitHub issue, modify a roadmap, or update unrelated documentation merely because a finding exists.

## 5. Apply proportionality

Choose the smallest coherent change that satisfies the agreed outcome. Avoid opportunistic refactoring, unrelated cleanup, speculative hardening and broad consistency sweeps. Do not absorb separately owned dependencies or adjacent work unless explicitly authorised.

## 6. Completion and reporting

When the task includes creating or updating GitHub issues, follow the canonical issue-body structure in `AGENTS.md` and `devdocs/development/issue-tracking-and-ai-workflow.md` §3. In particular, parent issues must show the complete nested `## Child issues` checklist immediately after `## Scope`; include every descendant beneath its immediate parent and derive each checkbox from live issue closure plus immediate-parent deliverable acceptance. Keep ancestor checklists synchronised and do not duplicate child-status checkboxes elsewhere in the issue. This skill does not define a competing issue format.

When acceptance conditions and required verification are complete:

- perform only the close-out work already required for the task;
- update existing progress records in place rather than creating duplicates;
- distinguish verified results from assumptions and untested areas;
- identify deferred work, limitations and material residual risks;
- explain why deferred work does or does not block the current task;
- stop.

Do not invent another phase of work after completing the authorised task.

## 7. Explicit authorisation

Material expansion requires explicit user approval. "Continue", general trust, or permission to use judgement within the task means continue within the established boundary; it is not blanket permission to pursue adjacent work.

When approval is needed, ask one concise question that states the proposed expansion and why it matters.

## 8. Conflict handling

A repository instruction, checklist, security standard or workflow that appears to mandate out-of-scope work does not silently expand delegated authority. Follow the highest-level scope-control rule, preserve safety by pausing where necessary, disclose the conflict and request authorisation. Never conceal a material risk merely because remediation is out of scope.
