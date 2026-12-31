# Process Guide: Adding New Module Functionality, Permissions & UI/UX

> **Audience:** Developers and AI coding agents adding new capabilities, workflows, or screens to any Entry.ERP module.  
> **Cross-Module Companion Guide:** [Implementing Cross-Module Functionality & Inter-Module Trust](implementing-cross-module-interactions.md)  
> **Normative References:** [Entry UX Architecture & Workbench Projection Spec](../specs/entry-ux-dag-projection-dsl-spec.md) · [Resource Subroles Catalogue](../specs/resource-subroles-catalog.md) · [ADR-0033](../adr/0033-custom-role-dag-prerequisite-enforcement.md) · [ADR-0034](../adr/0034-server-side-workbench-projection-and-access-tier-contract.md) · [ADR-0035](../adr/0035-subrole-first-permission-architecture.md) · [ADR-0036](../adr/0036-module-scoped-permission-isolation-and-inter-module-trust.md)

Whenever you add new functionality to an Entry.ERP module that introduces or modifies permissions, **do not start by editing HTML or adding buttons to a workbench**. Entry.ERP is **security-role-driven (DAG-first)**: follow this 9-step process in order so permissions, Resource Subroles, Separation of Duties (SoD), `access_tier` data scoping, SVG wireframes, server enforcement, and v2 UI stay mathematically and visually in sync.

---

## Step 1 — Register Subrole & Capabilities in the Permission Graph (`ADR-0035`)

**Files:** [`src/models/auth/permission-graph.js`](../../src/models/auth/permission-graph.js), [`src/models/auth/subrole-registry.js`](../../src/models/auth/subrole-registry.js), [`src/models/erp/sod-conflict-matrix.js`](../../src/models/erp/sod-conflict-matrix.js)

Every permission MUST belong to at least one registered Resource Subrole in `SUBROLE_REGISTRY`—free-standing orphan capabilities are prohibited by CI (`validateSubroleRegistry()`):

1. **Add canonical `module:resource:action` key(s)** to `CAPABILITY_REGISTRY` and verify the resulting Subrole(s) in `SUBROLE_REGISTRY`:
   - Follow the standard action ladder (`lookup → read → create / edit / draft / approve / release / void / manage`).
   - Assign the exact `kind` (`lookup`, `read`, `write`, `approve`, `release`, `admin`) and `controlRole` (`maker`, `checker`, `releaser`, `custodian`, or `null`).
   - Declare **strictly intra-module** cross-resource prerequisites in `RESOURCES` / `requires` (`ADR-0036`). **Never** add a cross-module permission prerequisite — if a form needs foreign reference options (such as Tax Codes, Bank Accounts, Projects, or Stock Items) or triggers an operation in another module, declare a trusted picker in `INTER_MODULE_REFERENCE_PICKERS` and follow [Implementing Cross-Module Functionality & Inter-Module Trust](implementing-cross-module-interactions.md).
   - Never add operational capabilities under `settings:*` (Admin Duty isolation per [ADR-0005](../adr/0005-erp-guid-per-erp-identity-db-and-three-tier-sod.md)).
2. **Register Separation of Duties (`G_sod`) rules:**
   - Check all 10 baseline conflict areas (Payables, Payroll, Treasury, Receivables, Books/close, Stock, Assets, Privileged Admin, Tax, and Cross-Module chains).
   - Add any new incompatible capability pairs or cross-module rules in `sod-conflict-matrix.js` / `buildSodEdges()`.
3. **Verify graph & subrole registry integrity immediately:**
   ```bash
   node --test test/unit/auth/permission-graph.test.js test/unit/auth/subrole-registry.test.js
   ```
   Confirm zero dangling references, zero orphan free-standing capabilities, and Kahn acyclicity passes.

---

## Step 2 — Check Resource Subroles & Human-Readable Labels

**Files:** [`packages/shared-ui/v2-roles-manager.js`](../../packages/shared-ui/v2-roles-manager.js), [`docs/specs/resource-subroles-catalog.md`](../specs/resource-subroles-catalog.md)

Because **Administration → People & Access → Roles & Permissions** projects every resource row into finite DAG-closed **Resource Subroles**:

1. **Add human-readable labels** if you introduced a new resource or action:
   - `RESOURCE_LABELS` and `RESOURCE_SINGULAR_LABELS`
   - `ACTION_LABELS` and `ACTION_SORT_ORDER`
   - `nameResourceSubrole()` so every valid DAG-closed combination for the resource gets a clear business name (e.g., *Asset Disposal Preparer*, *Asset Disposal Approver*, *Asset Disposal Self-Approver (SoD)*).
2. **Confirm topological ordering:** Verify the resource row appears **below** any intra-module resource it depends on (`sortResourcesTopologically()`).
3. **Update built-in templates deliberately:** Only add the new capability to `JOB_ROLE_TEMPLATES` or `MODULE_ROLE_CATALOG` where the job profile genuinely owns it—never grant broadly by default.
4. **Update [`docs/specs/resource-subroles-catalog.md`](../specs/resource-subroles-catalog.md)** with the new subrole rows and counts.

---

## Step 3 — Classify Data Sensitivity (`access_tier` & Sensitive Field Groups)

**Files:** [`src/models/ledger/account-scoping.js`](../../src/models/ledger/account-scoping.js), [`docs/adr/0034-server-side-workbench-projection-and-access-tier-contract.md`](../adr/0034-server-side-workbench-projection-and-access-tier-contract.md)

Permission to perform an action is **not** permission to see confidential figures:

1. **Classify GL accounts** touched by the feature into `general`, `payroll`, `banking`, or `executive`.
2. **Classify sensitive fields / field groups** on forms, tables, drawers, KPI cards, and exports (e.g., employee personal PII, remuneration, bank account BSB/numbers, counterparty bank details, unit costs/margins, tax identifiers, executive/director equity).
3. **Enforce four-channel server-side scoping:**
   - Strip unauthorized fields/columns on the server before response serialization.
   - If the feature displays journals or Review-Before-Commit accounting previews touching non-`general` accounts, project them through `projectScopedJournalEntry()` so restricted lines become balanced masked contra lines (`SUM(Dr) === SUM(Cr)`).
   - Ensure `Cmd+K` global search, Home Needs-Attention counts, CSV/PDF exports, and SoD conflict messages never leak restricted values.

---

## Step 4 — Implement Fail-Closed Server Endpoints (`requireSubrole()`) & Audit Provenance

**Files:** [`src/middleware/require-subrole.js`](../../src/middleware/require-subrole.js), `src/app.js`, `apps/<module>/app.js`, `src/models/<domain>/`

1. **Enforce Subrole authorization on every route:** Guard new routes directly with `requireSubrole('<module>:<resource>:<subrole>')` (and `access_tier` checks) server-side on every `GET`, `POST`, `PATCH`, `DELETE`, and workflow transition. Never rely on UI button hiding.
2. **Reject incomplete/invalid payloads fail-closed** with structured error codes and HTTP `400`/`403`/`409`.
3. **Record audit & provenance:**
   - Log state-changing actions to `erp_audit_logs` with actor identity and before/after context.
   - If the feature posts financial events to `Entry.Books` via the transactional outbox, attach the canonical initiating-principal provenance envelope and conform to the v2.0.0 interaction contract schema.

---

## Step 5 — Wire the Workflow into the 4-Slot v2 Workbench

**Files:** `apps/shell/public/v2/workbenches/<module>-workbench.js`, `packages/shared-ui/`

Map the new capability into the module's canonical **4-slot workbench layout** (and its declarative Module Workflow Spec per [ADR-0034](../adr/0034-server-side-workbench-projection-and-access-tier-contract.md)):

| Workbench Slot | Permission & UX Rule |
| :--- | :--- |
| **Slot 1 — Header & Primary CTA** | Render the primary creation/action button **only** when the caller holds the corresponding Maker/Write capability. Collapse Slot 1 completely for read-only viewers. |
| **Slot 2 — Functional Summary Cards** | Keep to 2–3 KPI cards with an inline icon, grounding context, and direct drill-down link. Redact or roll up totals outside the caller's `access_tier` with a calm scoped-view notice. |
| **Slot 3 — Tabs, Queues & Register Table** | Gate each tab/queue (`Drafts`, `Awaiting Approval`, `Ready to Release`, `Posted`) by its required capability (`read`, `approve`, `release`). Omit restricted columns on the server. |
| **Slot 4 — Inline Form / Detail Drawer / Review-Before-Commit** | Open multi-field operational creation/editing forms **inline** (full-page view, not cramped modals). Use the right-hand slide-over drawer (`packages/shared-ui/drawer.js`) for read-only inspection and mandatory **Review-Before-Commit** previews before posting or releasing funds. Mount bespoke accounting widgets (balanced multi-line Journal grid, Bank Rec matcher, Pay Run worksheet) in declared custom slots. |

**SoD Disclosure Rules:**
- Never show green *"SoD compliant"* for `MITIGATED` or `ACCEPTED` states.
- Clearly distinguish `Separated`, `Mitigated`, `Accepted`, and `Uncontrolled`, and keep critical/non-waivable conflicts blocked.

---

## Step 6 — Author / Update the Module SVG Wireframe & Visual QA

**Files:** `docs/specs/modules/wireframes/<module-slug>/workbench.svg` (and additional `<workflow>.svg` files where needed), `docs/specs/modules/<module-slug>.md` (§12), [`tools/check-ui-dsl.js`](../../tools/check-ui-dsl.js)

Every module screen must have a canonical, GitHub-safe SVG wireframe that serves as the visual contract for QA and future changes ([Module Specification Standard §12](../specs/module-specification-standard.md)):

### 6.1 SVG Wireframe Standard
- **Location:** `docs/specs/modules/wireframes/<module-slug>/<screen>.svg` (embedded in §12 of the module spec via `![...](wireframes/<module-slug>/<screen>.svg)`).
- **Canvas & dimensions:** `viewBox="0 0 1200 720"`, explicit light canvas (`#F8FAFC` / `#FFFFFF`) so it stays legible in both GitHub Light and Dark modes.
- **Accessibility & GitHub safety:** Mandatory `<title>` and `<desc>` tags; pure SVG + inline styles only — **zero** `<script>`, **zero** `<foreignObject>`, and **zero** external font URLs.
- **4-Slot Callout Pins:** Include numbered callout pins (`① ② ③ …`) mapped directly to the §12 callout table showing Slot 1 (Header + CTA), Slot 2 (2–3 Functional Summary KPI cards), Slot 3 (single-row classic underline tabs + register table), and Slot 4 (inline form or right-hand Review-Before-Commit drawer), plus SoD and `access_tier` indicators.

### 6.2 How to Visually QA What Screens Look Like
1. **Run automated wireframe & UI-DSL checks:**
   ```bash
   npm run lint:ui-dsl
   node --test test/architecture/module-registry/module-spec-standard-contract.test.js
   ```
2. **Side-by-side Wireframe vs. Live Screen QA:**
   - Open the SVG wireframe directly in a browser (or in GitHub) alongside the live v2 screen (`http://localhost:3000/v2/#<module>`).
   - Seed representative personas (`node scripts/seed-qa-personas.js`) and inspect the live screen across **Maker**, **Checker / Releaser**, **Restricted Staff (`general` tier only)**, and **Sole Operator** accounts.
   - Verify: every callout pin in the SVG matches the live workbench; unauthorized CTAs/tabs disappear cleanly without dead doors; restricted `access_tier` columns/totals are masked; SoD warnings are non-green and plain-English; responsive layouts hold at `800×600`, `1024×768`, tablet, and mobile viewports.

### 6.3 How to Modify a Screen Safely After QA
When QA finds a layout, hierarchy, or usability issue (for example, misaligned controls, crowded columns, or missing prerequisite hints):
1. **Update the SVG wireframe & §12 callout table first** so the visual blueprint remains the single source of truth.
2. **Update the Module Workflow Spec / v2 workbench implementation** (`apps/shell/public/v2/workbenches/<module>-workbench.js` or `packages/shared-ui/`) to match the revised wireframe.
3. **Re-verify** with `npm run lint:ui-dsl`, `module-spec-standard-contract.test.js`, `ui-capability-fuzz.test.js`, and a fresh visual pass in the browser across personas.

---

## Step 7 — Enforce Visual Craft, CSP & Accessibility Guardrails

Before considering the UI complete, verify every screen change against Entry's non-negotiable UI standards:

- **Strict CSP:** Pure ES modules only; **zero** inline `onclick=` / `onchange=` / `onsubmit=` handlers and zero inline `<script>` tags.
- **No raw browser dialogs:** Never use `window.alert()`, `window.confirm()`, or `window.prompt()`.
- **Minimal-Pill Discipline & clean tables:** Use clean row-based tables and underline tabs—no decorative pill sprawl or nested card grids.
- **Human-readable copy:** Never leak internal `snake_case` keys or `UPPER_SNAKE_CASE` enum tokens (`SINGLE_OWNER`, `ap_clerk`, `payables:bill:create`) into user-facing UI text.
- **WCAG 2.2 AA (with Entry AAA targets):** Semantic headings and `<th scope="col">`, visible focus rings, full keyboard navigation, `Escape` closes drawers with focus restoration, `prefers-reduced-motion` respected, and status never conveyed by colour alone.

---

## Step 8 — Verify Across Unit, Integration, Fuzz & Browser Suites

Run and extend the relevant test suites:

1. **Permission Graph & DAG Closure:**
   ```bash
   node --test test/unit/auth/permission-graph.test.js
   ```
2. **Custom Role Prerequisite & SoD Enforcement:**
   ```bash
   node --test test/integration/catalog/erp-custom-roles.test.js test/unit/ui/v2-roles-manager.test.js
   ```
3. **Combinatorial UI Capability Fuzzing (no dead doors, no broken pickers, no `access_tier` leaks):**
   ```bash
   node --test test/architecture/ux/ui-capability-fuzz.test.js
   ```
4. **Module & Contract Tests + End-to-End Playwright Journeys:**
   - Test at least **four personas** for any workflow with approvals/releases: *Maker*, *Checker/Releaser*, *Restricted Viewer* (general `access_tier` only), and *Sole Operator* (verifying residual-risk warning without self-approval pretence).

---

## Step 9 — Update Documentation & Pass All CI Gates

1. Update:
   - [`docs/specs/resource-subroles-catalog.md`](../specs/resource-subroles-catalog.md) (new subroles / prerequisites / SoD status)
   - Relevant module specification in `docs/specs/modules/` and its SVG wireframe(s) in `docs/specs/modules/wireframes/`
   - Administrator/user guide in `docs/guides/` if workflows or role configuration changed
2. Run local verification before committing:
   ```bash
   npm run lint && npm run lint:ai-directives && npm run lint:ui-dsl
   ```
3. Push and confirm all domain-grouped GitHub Actions CI checks pass 100% green before closing the tracked issue.
