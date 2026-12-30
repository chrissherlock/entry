# Entry.ERP Design-Time DAG-First Projection DSL Specification (`dsl: 2.0.0`)

This directory (`devdocs/ui-dsl/`) is a **design-time and CI-only** authoring workspace. It has **zero browser runtime footprint** and is strictly excluded from Express static mounts.

- **Normative Source of Truth:** [`docs/specs/entry-ux-dag-projection-dsl-spec.md`](../../docs/specs/entry-ux-dag-projection-dsl-spec.md)
- **Visual Companion Guide:** [`docs/specs/entry-ux-dag-projection-dsl-guide.pdf`](../../docs/specs/entry-ux-dag-projection-dsl-guide.pdf)

## Four Artifact Formats
1. **Read-Only Policy View (`policy/entry.dag`):** Generated deterministically from `src/models/auth/permission-graph.js` and `src/models/erp/sod-conflict-matrix.js` via `node tools/export-dag.js`.
2. **Role / Organisation Input (`roles/*.role`):** Declares `plane`, `governance`, `tiers`, and `grants` (plus separate operating-arrangement, natural-person, and compensating-control bindings for identity-aware SoD verification).
3. **Canonical Screen Spec (`screens/*.ui.dsl`):** One versioned spec per Canonical Screen (16 total) with `@meta`, `@graph-binding`, `@role-projections`, `@slot-bindings`, `@craft-per-projection`, optional `@custom-region`, and `@verify`.
4. **Materialized Projection (`out/<role>.ui`):** Closed-world output of `node tools/project-role-ui.js` with `@resolved-closure`, `@nav`, `@screen`, `@craft`, and design-time `@omitted-proof`.

## Two-Phase Authoring Workflow
1. **Phase A:** Run `node tools/export-dag.js` if permissions changed, edit `screens/*.ui.dsl`, run `node tools/check-ui-dsl.js` and `node tools/project-role-ui.js`, and review the `.ui` diffs.
2. **Phase B:** Implement plain, CSP-safe HTML/CSS/ES modules, stamp `@ui-dsl-source <spec>@<version> sha256:<digest>` at line 1, update `registry.json`, and run `npm run lint:ui-dsl`.
