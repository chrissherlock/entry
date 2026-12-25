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
| Scope expansion | Obtain explicit approval first | Opportunistic refactoring, unrelated fixes, new issues, roadmap changes, broad documentation updates, extra assurance programmes |

A change is not "necessary" merely because it is beneficial, prudent, nearby or easy to perform.

## 3. Preserve autonomy inside the boundary

Agents should batch related work, follow dependencies depth-first, run relevant tests, make coherent changes and maintain existing progress records without asking for permission at every step. Scope control is not a requirement to stop after each acceptance criterion.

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

When the task includes creating or updating GitHub issues, follow the canonical issue-body structure in `AGENTS.md` and `devdocs/development/issue-tracking-and-ai-workflow.md` §3 and §5. Parent issues must show a bounded, nested `## Child issues` checklist immediately after `## Scope`: direct children plus at most four nested descendant levels (two spaces per level; maximum eight leading spaces). Every displayed row is a linked task-list checkbox beneath its immediate parent. If a row at the cutoff has deeper descendants, retain its checkbox, append **contains descendants; see this issue**, and omit deeper rows from this ancestor's list; the linked issue carries its own bounded checklist. Never flatten hidden descendants into siblings or use tree glyphs/continuation lines. Derive checkbox state from live issue closure plus immediate-parent deliverable acceptance. Keep visible ancestor checklists and cutoff markers synchronised, and verify rendered GitHub checkboxes when available; Markdown source alone is not proof. Do not duplicate child-status checkboxes elsewhere in the issue. This skill does not define a competing issue format.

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
