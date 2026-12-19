# Entry.ERP — Retired Implementation Dependency & Sequencing Guide

<!-- lifecycle-metadata -->
> **Status:** `Superseded`
> **Owner:** entry.erp
> **Updated:** 2026-12-20
> **Roadmap Stage:** Historical planning material; superseded by the authoritative dependency-ordered roadmap and current issue tracker
> **Linked Issues:** #69, #124, #125, #157
> **Superseded By:** [Authoritative Master ERP Roadmap](2026-12-10-entry_erp_unified_roadmap.md)

## Retirement notice

This document is retained as historical planning evidence, not as an executable dependency graph.

Its former source, `combined-plans.md`, is not present in the repository; the thirteen plans it indexed have been moved to `devdocs/plans/completed/`; and the diagram contains circular relationships. It must not be used to sequence current implementation work.

Use these current sources instead:

- [Authoritative Master ERP Roadmap](2026-12-10-entry_erp_unified_roadmap.md) for module architecture, ownership boundaries and broad delivery waves.
- [Dependency-ordered issue triage proposal](https://github.com/chrissherlock/entry/pull/236) for the proposed issue-level prerequisites; use the [GitHub issue tracker](https://github.com/chrissherlock/entry/issues) for live status.
- [ADR-0008: Cross-Module Domain Ownership Matrix](../../docs/adr/0008-cross-module-domain-ownership-matrix.md) and the [operational ownership matrix](../../docs/specs/erp-module-ownership-matrix.md) for current domain ownership.
- [GitHub issue tracker](https://github.com/chrissherlock/entry/issues) for live status.

Do not add new dependencies to this retired diagram. If a future dependency graph is needed, derive it from explicit, acyclic issue prerequisites and validate it in CI.
