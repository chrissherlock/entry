---
name: entry-ux-standards
description: Enforces Entry's 16-Screen UX Architecture, Permission-Composed Workbenches (G_dep/G_sod), Strict Tenant vs. Catalog Plane Isolation, Wave 4 Visual/Form/Safety Standards, Strict CSP, and WCAG 2.2 AA + Entry AAA (7:1 Light/Dark) Accessibility Contracts.
---

# Entry UX Architecture & Quality Standards (`Entry.ERP`)

Use this skill whenever designing, building, reviewing, or refactoring any HTML, CSS, frontend JS, shell, auth flow, workbench, settings panel, catalog console, or permission/capability contract in Entry.

## 1. "Even Over" Tie-Breaker Order
When design or engineering trade-offs collide, resolve them strictly in this order:
1. **Financial safety** even over click count.
2. **Clarity** even over aesthetics or minimalism.
3. **Explicitness** even over cleverness or hidden gestures.
4. **Daily operator speed** even over one-time onboarding decoration.

## 2. The 16 Canonical Screens & Three Security Planes
Never invent orphan pages or mix security planes:
- **#1 Unauthenticated Auth Shell** (Tenant Sign In, Catalog Admin Sign In / Mandatory Reset, Session Expired, First-Time Setup): centered `400–440 px` max-width card on shared neutral canvas, stripped navigation (no sidebar/top-bar chrome), pre-auth `Testing`/`Development` full-width amber warning strip, persistent top `<label for>`, `autocomplete="username"` / `current-password` / `new-password`, accessible password visibility toggle (`aria-pressed`), keyboard/`Enter` submit, preserved username on failure, calm `role="alert"` inline error banner (never raw `401`).
- **#2–#15 Tenant Authenticated Screens** (Home Workbench + 12 Module Workbenches [`Entry.Books` + 11 operational modules] + Tenant Settings / IAM): Slim Top Context Bar (max 4 regions) + fixed-width Persistent Left Sidebar driven by `GET /api/v1/me/capabilities`.
- **#16 Platform Catalog Administration Console (`public/systems.html`, `catalog.db`, ADR-0005 / ADR-0021 / ADR-0022):** Strictly isolated infrastructure plane. Uses an explicit `Platform Catalog Admin` header (no tenant entity/currency or Personal-vs-Business switcher). Never mount Catalog Admin links in a tenant sidebar, never expose tenant ledger contents inside Catalog Admin, never leak physical DB file paths in inventory, and show `catinv_...` bearer secrets once only.

## 3. 4-Slot Workbench & Controls-Driven UX
Every Module Workbench uses four predictable, self-collapsing slots:
1. **Top Action Bar:** 1–3 high-frequency primary verbs; collapses completely when the caller has zero mutate capabilities.
2. **Status & Queue Strip:** Clickable operational queue counters acting as instant list filters; omit raw outbox sync buttons (`data-admin-diagnostics-only` gated to `Admin Duty`).
3. **Domain Tabs:** Land dynamically on the first permitted tab; `*:lookup` alone never exposes a management tab.
4. **In-Place Detail / Review-Before-Commit Drawer:** Slide-over inspection & preview replacing `window.confirm()` on consequential actions with affected records, totals, reversibility, and the exact **Resulting `Entry.Books` Journal (`Dr / Cr`)**.
- **Governance Mode:** Under `DUAL_DUTY_MAKER_CHECKER`, render Maker handoffs (`Submit for Approval`), inline Checker/Releaser control evidence with left accent borders, and soft-SoD `Request Review`. Under `SINGLE_OWNER`, permit direct single-step save/post (still protected by Review-Before-Commit) with non-blocking `INFORMATIONAL` SoD notices.
- **Unified 5-Category Business Status Taxonomy:** `Saved (Draft)`, `Awaiting Approval`, `Approved · Posting Delayed`, `Approved · Posted to Books`, `Failed`.

## 4. Permission Graph (`G_dep` / `G_sod`) Rules
- Register every capability in `src/models/auth/permission-graph.js` (`module:resource:action`, `kind`, `controlRole`, `uiSlots` or `backendOnly: true`, `RESOURCES` foreign-key references for auto-`:lookup`).
- Never hardcode role names in frontend code; compose UI strictly from `GET /api/v1/me/capabilities`.
- Always run `node --test test/unit/auth/permission-graph.test.js test/architecture/ux/ui-capability-fuzz.test.js` after any permission or UI-slot change.

## 5. Visual, Form Safety, Accessibility & CSP Bar
- **Tokens & Themes:** Upfront HSL 100–900 scales for **both Light and Dark themes** (no `#000000`), non-linear spacing (`4..768 px`), fixed `px`/`rem` type scale (never `em` font sizing), tabular right-aligned numerals on currency columns, pagination (never infinite scroll on ledgers).
- **Accessibility (No Regression):** WCAG 2.2 AA conformance **while preserving** Entry's Level AAA design targets (`>= 7:1` Light & Dark contrast, `>= 44×44 px` primary interactive hit targets, skip links, full keyboard/`Escape`/focus-restoration, `prefers-reduced-motion`).
- **Form Safety & Destructive Hierarchy:** Persistent left-aligned top labels; never pre-fill financially risky defaults (e.g., asset disposal proceeds, tax overrides, payment-release bank accounts); preserve input on error; in-page destructive triggers use secondary/tertiary styling, reserving solid red strictly for the final drawer confirmation with `Cancel` as safe default.
- **Strict CSP (`docs/specs/csp-policy.md`):** External ES modules (`type="module"`) only, zero inline event handlers (`onclick`, `onchange`), explicit HTML escaping on all dynamic strings.
- **Strangler Fig Cutover:** Ship new workbenches on parallel `/v2/` routes with a *"Try New Workspace"* toggle; retire legacy `public/` views only after passing all 5 Release Gates (Trunk Test, Nielsen 10, WCAG 2.2 AA + Entry AAA, 3-User DIY, Token/CSP/Fuzz).

## 6. Responsive Layout, Component Ergonomics & Playwright Geometry Rules
Apply these rules to all v2.0 Daintree shell bars, cards, selectors, and responsive views:
- **Deterministic CSS Grid + Container Queries over `flex-wrap` + `order`:** Never rely on `flex-wrap: wrap` + CSS `order` for multi-region headers or toolbars (varying text lengths cause items to jump unpredictably between rows). Wrap the bar in a `container-type: inline-size` container and transition atomically between explicit `grid-template-areas`. When two adjacent cells on Row 2 share a `border-top` hairline, set `column-gap: 0` (using cell `padding-right` for spacing) and `align-self: stretch` on both cells so the hairline is pixel-straight and unbroken.
- **Single-Row Mobile Topbar (`<= 640px`, `56px` max):** Never stack 3 rows of bordered boxes into a mobile header. Keep the mobile top bar to a single `56px` row (`brand` left + `utilities` right) and host secondary workspace context and duty/view switchers inside the slide-over navigation drawer header (`#v2-sidebar-context`) and Account popover (`#v2-menu-context`), while `#v2-env-strip` continues to render above the bar for non-PROD environments.
- **Icon Fallback Instead of Awkward Ellipsis (`<= 440px` or `>50%` Truncation):** Never leave identity/account dropdowns awkwardly truncated (`Name... ▾`) on portrait phones. Switch cleanly to a `20×20` user icon + caret via `@container (max-width: 440px)` (plus a `ResizeObserver` fallback whenever `>50%` of the display name would be cut off), keeping the full name in `aria-label` and `title` (WCAG 4.1.2).
- **Quiet Enterprise Status & Duty Tags (Zero Puffy Pills, Zero Muddy Dark-Mode Brown):** Use `6px` rounded bordered containers with a `6px` semantic status dot (`::before`) and WCAG AAA text contrast (`>= 12.8:1` Dark / `16.4:1` Light). Never use pill-shaped (`999px`) status badges or saturated/muddy dark-mode fills, and always pair color dots with explicit text labels (WCAG 1.4.1).
- **Enriched Functional Summary Cards Only (2–3 per Row, Equal Visual Weight, Subgrid Alignment):** Every KPI/summary card must include `.v2-metric-head` + `.v2-metric-icon` (concise 1-line label), primary value, and a vertical `.v2-metric-foot` (subtle `border-top` hairline, `.v2-metric-sub` context, and bottom-pinned `.v2-metric-link` drill-down). Use CSS `grid-template-rows: subgrid` (`grid-row: span 3`) so headers, values, and footer hairlines align pixel-for-pixel across sibling cards, and transition 3-card strips directly from `3-across` (`> 760px`) to `1-across` (`<= 760px`) so all 3 cards keep identical width and visual weight.
- **Semantic Radio Card Groups & Separated Danger Disclosures for Policy/Mode Controls:** Never place a high-risk control bypass (such as `Turn Off SoD`) as an equal-weight peer button beside legitimate operating modes, and never force users to click a live toggle just to discover what it does. Use a native `<fieldset>` + `<legend>` + `<input type="radio">` 3-card grid (showing each option's rule upfront, collapsing to 1 column at `<= 900px`) and isolate dangerous overrides inside a separated `<details class="v2-danger-disclosure">` requiring explicit audit-trail acknowledgement.
- **Automated Geometry Invariants in Playwright:** Responsive E2E specs (`tests/browser/v2-responsive.spec.js`) must assert concrete DOM bounding-box invariants—not merely `toBeVisible()`—including `scrollWidth <= clientWidth + 1`, `>= 44×44 px` touch targets, single-row topbar height (`<= 68 px`) on wide desktop and mobile, primary-row alignment (`|userBox.y - toggleBox.y| <= 12 px`), and Row-2 isolation on tablet (`contextBox.y >= toggleBox.bottom - 2`).
- **Reusable Milestone Workflow Tracker (`packages/shared-ui/workflow-tracker.js`):** For multi-step accounting/approval/lodgement/outbox workflows, use `renderWorkflowProgressTracker()` and `renderExpandableWorkflowRow()` (native `<details>`, connected horizontal-to-vertical `<ol>` milestone stepper with `completed`/`current`/`pending`/`warning`/`failed` states, `aria-current="step"`, structured `<dl>` details, and quiet `6px` status tags) rather than hand-rolling one-off progress bars.
