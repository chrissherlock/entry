# Named UI-DSL Invariants (`R-UI-*`, `R-UX-*`, `R-DAG-*`, `R-A11Y-*`, `R-SEC-*`)

## Graph & Security Invariants (`R-DAG-*`, `R-SEC-*`)
- **R-DAG-01 (Downward-Closure Completeness):** Every `binds-lookup=` and preview call inside an action bound to `u` must lie in `↓u` in `G_dep`.
- **R-DAG-02 (Monotonicity & Safe Collapse):** Every non-empty valid ideal resolves to `>= 1` entry in `landing-order`; empty action bars, queues, and tabs collapse cleanly.
- **R-DAG-03 (Identity-Aware SoD & Dispositions):** `G_sod` conflicts are detected across every governance mode (no `SINGLE_OWNER` bypass). Independence is evaluated by natural-person identity. Critical/non-waivable conflicts remain blocked. `MITIGATED` and `ACCEPTED` remain visible conflicts and never render as green `"SoD compliant"`.
- **R-DAG-04 (Strict `lookup` vs. `read` Boundary):** `kind: lookup` unlocks picker tuples only; never management tabs or sensitive columns.
- **R-SEC-01 (Hard Plane Partition):** Zero cross-plane links or keys across `pre-auth`, `tenant`, and `catalog`.
- **R-SEC-02 (Orthogonal `access_tier` Masking):** Ledger/report slots declare Full, Scoped (balanced masked contra lines / anonymized summary), and Empty states across Navigation, `Cmd+K` Search, Home counts, Review-Before-Commit previews, and SoD conflict explanations.
- **R-SEC-03 (Strict CSP & Provenance):** External ES modules only, zero inline `onclick=`/`onchange=`, zero `window.confirm`/`window.alert`, and valid `@ui-dsl-source` SHA-256 provenance headers matching `registry.json`.

## Visual Craft, UX & Accessibility Invariants (`R-UI-*`, `R-UX-*`, `R-A11Y-*`)
- **R-UI-01 (Color & Contrast):** No `#000000` text; `>= 7:1` AAA primary text/numerals/controls and `>= 4.5:1` AA tertiary/amber tints in both Light and Dark themes.
- **R-UI-02 (Typography & Minimal-Pill Discipline):** `px` or `rem` font sizing only (never `em`); underline tabs for Domain Tabs and segmented metric tabs for Queue Strips (never pills).
- **R-UX-01 (8 Runtime States & Safe Defaults):** Loading (`> 250 ms`, `CLS = 0`, lock submit), Empty, Partial/Scoped, Toast vs. Banner, Dirty-Form Guard, Stale-409 Reload, Inline Error Recovery, and Deep-Linked URL State; never pre-fill financially risky defaults.
- **R-A11Y-01 (WCAG 2.2 AA + Entry AAA Targets):** Explicit `<label for>`, auth `autocomplete`, `>= 44x44 px` primary targets, keyboard-only operation, focus trap/restore, and `prefers-reduced-motion`.
