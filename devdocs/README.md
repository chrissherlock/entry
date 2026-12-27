# Entry.ERP Developer & Planning Documentation Governance

> **Authoritative Master ERP Roadmap:** [2026-12-10 Entry.ERP Unified Roadmap](plans/2026-12-10-entry_erp_unified_roadmap.md)  

> **GitHub Issue:** `#69`

---

## 1. Six-Level Documentation Hierarchy

To prevent stale or similarly named plans from competing as sources of truth, Entry.ERP follows a strict 6-level documentation hierarchy:

| Level | Artifact Class | Canonical Location | Authority |
| :---: | :--- | :--- | :--- |
| **1** | **Architecture & Product Charter** | `ARCHITECTURE.md`, `devdocs/architecture/entry-financial-authority.md` | Enduring purpose, financial authority doctrine, and system boundaries. |
| **2** | **Architecture Decision Records** | `docs/adr/0001-*.md` – latest numbered ADR (`docs/adr/README.md`) | Accepted ADRs are binding and preserve supersession history. Proposed ADRs are visible for review but are not binding until accepted. |
| **3** | **Master ERP Roadmap** | `devdocs/plans/2026-12-10-entry_erp_unified_roadmap.md` | **Single authoritative** module delivery sequence and stage gates. Current issue-level prerequisites are maintained in the [GitHub issue tracker](https://github.com/chrissherlock/entry/issues). |
| **4** | **Module & Integration Specifications** | `docs/specs/*.md`, `docs/api/*.md`, `docs/openapi/v1.json` | Current ownership matrix, commands vs. trusted events boundary, API contracts, and precision rules. |
| **5** | **Active Implementation Plans** | `devdocs/plans/*.md` | Short-lived execution plans linked to a roadmap stage and GitHub issues. |
| **6** | **Completion Records** | `devdocs/plans/completed/*.md` | Delivered scope, test evidence, migrations, and remaining limitations. |

---


## Developer Quality & Diagnostics

The [Developer Quality & Diagnostics Handbook](developer-quality-and-diagnostics.md) is the cross-cutting engineering playbook for test selection, CI failure investigation, request-trace use, regression analysis and quality-tooling gaps. It complements this planning hierarchy; it does not replace module specifications, ADRs or operational troubleshooting guidance.

## 3. Documentation as a Development Requirement

Documentation is part of the implementation deliverable, not optional post-implementation polish. For every substantive issue and pull request:

1. **Before implementation**, inspect the applicable roadmap stage, active implementation plan, module specifications, API/event contracts, related ADRs, user manuals and existing GitHub issues. Identify the authoritative documents that govern the behaviour being changed.
2. **Record architectural decisions explicitly.** Add a new sequential ADR for a material change to ownership boundaries, trust, persistence, financial invariants, event contracts or cross-module responsibilities. Do not silently rewrite an accepted ADR to change its historical decision; supersede it with a new ADR when necessary.
3. **Update the source of truth with the implementation.** Update module specifications and API/event contracts when behaviour or interfaces change; update active plans and acceptance criteria; update user manuals when user-visible workflows or controls change. Avoid creating duplicate documents where an existing canonical document should be amended.
4. **Link the evidence.** The GitHub issue and PR must link the relevant decision, specification, plan and user-facing documentation. The PR description must list documentation changes or explain why none are warranted.
5. **Verify consistency before completion.** Review code, tests, API schemas/examples, specifications, plans and manuals together. A change is not complete while these disagree. Record actual test commands/results and remaining limitations in the plan or completion record.
6. **Close the documentation lifecycle.** When an implementation plan is complete, move it to `devdocs/plans/completed/`, update its lifecycle metadata and record delivered scope, commit/PR references, verification evidence and outstanding limitations.

A documentation review should be proportionate: a local refactor may need only a plan or design note, while a financial posting or cross-module contract change normally affects an ADR, module specifications, event/API contract, implementation plan, tests and relevant user guidance.

## 4. Planning Document Lifecycle Metadata Standard

Every planning document under `devdocs/plans/` (and superseded historical drafts) must include a standardized metadata block immediately below its `# Title`:

```markdown
> **Status:** `Proposed` | `Approved` | `In Progress` | `Implemented` | `Superseded`
> **Owner:** `<module or area>`
> **Updated:** `YYYY-MM-DD`
> **Roadmap Stage:** `<Link to 2026-12-10-entry_erp_unified_roadmap.md + stage>`
> **Linked Issues:** `#...`
> **Superseded By:** `<relative link>` *(required when Status is `Superseded`)*
```

- **Never delete useful historical decisions** — mark replaced drafts `Status: Superseded` with an explicit `Superseded By:` link.
- **When a plan is delivered**, move it to `devdocs/plans/completed/` and record delivered scope, commits/tests, and any remaining limitations.
- Automated enforcement runs in `test/docs-lifecycle-governance.test.js`.


## Test quality and continuous improvement

The [aggregation of marginal gains for testing](testing/aggregation-of-marginal-gains.md) is the engineering principle for continuously improving test quality, feedback speed, reliability and diagnostics through small, measured changes. It complements the [Developer Quality & Diagnostics Handbook](developer-quality-and-diagnostics.md) and the detailed [testing methodology](testing/test-methodology.md).


### Calculation references

- [Specialist Calculation Reference](testing/specialist-calculation-reference.md) — implemented tax/GST, payroll, stock, asset, project and investment calculations, rounding/allocation rules, worked examples, test evidence and capability limits.

### Test profiling

- [Node.js Unit-Test Profiling](testing/node-test-profiling.md) — opt-in per-test/per-file timings, full-suite V8 CPU profiles, flamegraphs and CPU timelines.


### Application performance profiling

- [Application Performance Profiling Guide](testing/performance-profiling.md) — Node.js and Chromium CPU profiles, browser timeline, request waterfall and profiling artifact requirements.


## Writing and AI directive governance

The [STE Writing and AI Directive Governance Guide](../docs/guides/ste-writing-and-ai-directives.md) defines the 80% ASD-STE100-informed writing target, controlled vocabulary, cross-AI pointers and automated checks. The authoritative rules remain in the root `AGENTS.md`.
