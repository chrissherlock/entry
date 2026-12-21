# Specification: Entry UX Architecture, Permission-Composed Workbenches & Wave 4 Quality Standards

- **Status:** Draft (Normative Target Architecture)
- **Date:** 2026-12-22
- **Related Plan:** [Entry UX Consolidation & Usability Plan](../../devdocs/plans/2026-12-16-entry-ux-consolidation-usability-plan.md)
- **Extends:** [ADR-0004: Single-Origin Entry.ERP Shell](../adr/0004-entry-erp-shell-and-app-extraction.md), [ADR-0009: Separate Entity/Book Context from UI Profile](../adr/0009-entity-book-type-vs-ui-profile.md), [ADR-0012: Per-Module RBAC & Cross-Module SoD](../adr/0012-per-module-rbac-and-cross-module-sod-conflict-matrix.md)
- **Hierarchy Level:** Level 4 — Cross-Cutting UI & Interaction Specification ([devdocs/README.md](../../devdocs/README.md))

---

## 1. Purpose & Core Principles

This specification defines the normative UI architecture, permission-composition contracts, visual/interaction standards, and release gates for Entry's **14 Canonical Screens**: **1 Unauthenticated Auth Shell** (Sign In, Session Expired, First-Time Setup / Password Reset) and **13 Authenticated Screens** (Home Workbench, 11 Module Workbenches, and Settings / IAM).

### 1.1 "Even Over" Tie-Breaker Principles
When design trade-offs collide, resolve them in this strict order:
1. **Financial safety** even over click count.
2. **Clarity** even over aesthetics or minimalism.
3. **Explicitness** even over cleverness or hidden gestures.
4. **Daily operator speed** even over one-time onboarding decoration.

### 1.2 Architectural Guardrails
- **One financial authority:** `Entry.Books` remains the authoritative general ledger; UX consolidation never weakens double-entry precision, control-account ownership, or server-side authorization.
- **Permission-composed, not persona-hardcoded:** Navigation, action bars, tabs, and queue strips derive solely from server-resolved capabilities (`GET /api/v1/me/capabilities`), never hardcoded role names in frontend code.
- **No unwired chrome:** Never render tabs, uploaders, or actions whose backend contract is unimplemented.
- **Progressive disclosure over permanent simplification:** `Personal View` (`SIMPLIFIED_PERSONAL`) and `Business View` (`FULL_ACCOUNTING`) change terminology and default depth only, never permissions or posted accounting truth (ADR-0009).

---

## 2. Canonical 14-Screen Architecture & Application Shells

### 2.1 Authenticated Application Shell
Every authenticated canonical screen (Home Workbench, 11 Module Workbenches, and Settings / IAM) mounts the same shared shell from `packages/shared-ui/`:

1. **Slim Top Context Bar (max 4 regions):**
   - `Entry` brand mark (navigates to Home Workbench).
   - **Active System Context:** Entity/book name, functional currency, and Environment badge (with a full-width amber warning strip outside Production).
   - **Workspace View Indicator:** `Personal View` or `Business View` (clarifying presentation-only scope).
   - **User Menu Popover:** Secondary controls (`My Preferences`, `Theme`, `Timezone`, `User Manual`, `Settings`, `Sign Out`).
2. **Persistent Left Sidebar (fixed pixel width):**
   - Replaces the flat card-grid launcher everywhere.
   - Grouped by work area (`Money / Planning / Accounting` in Personal view; `Finance / Operations / People / Accounting` in Business view), with `Settings` and `Administration` anchored at the bottom.
   - Sidebar order is fixed for spatial memory — never dynamically reordered by usage frequency.

### 2.2 Unauthenticated / Auth Shell (Sign In, Session Expired, First-Time Setup / Password Reset)
The logon and pre-authentication flows are a first-class Canonical Screen built on the same `packages/shared-ui/` CSS tokens and form primitives so the "one Entry experience" promise holds from the first second:

1. **Centered `max-width` Card on the Shared Canvas:**
   - Render a single-column card with a fixed `max-width` of **`400–440 px`** centered on the shared cool HSL neutral canvas (no fluid 12-column grid stretching). The card only shrinks when the viewport is narrower than its max-width.
2. **Stripped Navigation (Zero Distraction Chrome):**
   - Omit the persistent left sidebar and authenticated top-bar chrome completely, leaving only the `Entry` brand mark, the focused auth form, and clear recovery actions.
3. **Pre-Auth Environment Awareness:**
   - Render the full-width `Testing` / `Development` amber warning strip across the top of the unauthenticated viewport whenever the instance is non-production, preventing users from accidentally typing production credentials into a test instance (or vice versa).
4. **Form, Password-Manager & Error Hygiene:**
   - Use persistent left-aligned top labels (`<label for>`) above every input — never placeholder-only labels.
   - Set standard browser/password-manager attributes (`autocomplete="username"`, `autocomplete="current-password"` on Sign In, and `autocomplete="new-password"` on First-Time Setup / Password Reset).
   - Provide an accessible password visibility toggle (`<button type="button">` with clear `aria-label` / `aria-pressed` state).
   - Support full keyboard navigation and `Enter`-key form submission.
   - Preserve the entered username after a failed login attempt and present a calm, plain-English inline error banner (`role="alert"` / `aria-live="assertive"`) rather than raw `401` / HTTP error responses.
5. **Covered States:**
   - **Sign In** (including explicit Operational vs. Admin Duty selection where enabled, in plain language),
   - **Session Expired** (calm re-authentication notice preserving the safe return-to path),
   - **First-Time Setup / Password Reset** (same centered card, password rules shown upfront, clear recovery path).

### 2.3 The 4-Slot Module Workbench Contract
Every Module Workbench is assembled from four predictable, self-collapsing slots:

| Slot | Purpose | Self-Collapsing Rule |
| :--- | :--- | :--- |
| **1. Top Action Bar** | 1–3 high-frequency primary verbs (`+ New Bill`, `Draft Payment Batch`). Infrequent actions move to `More` or `Settings`. | Collapses completely when the caller holds zero create/mutate capabilities in the module. |
| **2. Status & Queue Strip** | Clickable operational queue counters (*Drafts*, *Awaiting Approval*, *Overdue*) acting as instant list filters. | Renders only queues backed by capabilities the caller holds. |
| **3. Domain Tabs** | Core operational surfaces of the module (`Bills`, `Payment Batches`, `Suppliers`). | Shell lands dynamically on the first permitted tab; tabs lacking `:read` are omitted (`*:lookup` alone does not expose management tabs). |
| **4. In-Place Detail / Review-Before-Commit Drawer** | Slide-over panel for record inspection, editing, inline control evidence, and consequential previews. | Replaces `window.confirm()` on consequential actions with affected records, totals, reversibility, and the exact **Resulting Entry.Books Journal (Dr / Cr)**. |

### 2.4 Unified 5-Category Business Status Taxonomy
Operational workbenches must not expose raw outbox plumbing (`Sync Outbox to Entry.Books`) to everyday operators. All operational posting states map to five consistent semantic pills (rendered as dark saturated text on light tinted backgrounds with ≥ 4.5:1 contrast plus an icon/label):
1. `Saved (Draft)`
2. `Awaiting Approval`
3. `Approved · Posting Delayed`
4. `Approved · Posted to Books`
5. `Failed` (technical retry/dead-letter inspection lives strictly under `Administration`).

---

## 3. Permission Graph & UI Aggregation Contracts

### 3.1 Graph Model ($G_{dep}$ and $G_{sod}$)
- Permissions are modeled as two overlaid graphs over canonical `module:resource:action` nodes:
  - **Prerequisite DAG ($G_{dep}$):** Directed dependency edges (including structural entailment and resource foreign-key `:lookup` dependencies).
  - **Undirected SoD Conflict Graph ($G_{sod}$):** Mutual-exclusion constraints derived from `controlRole` tags (`maker`, `checker`, `releaser`, `custodian`, `observer`) and explicit toxic-pair rules.
- A role is valid if and only if its permission set is **downward-closed in $G_{dep}$** and an **independent set in $G_{sod}$** after transitive closure (under `governanceMode = 'DUAL_DUTY_MAKER_CHECKER'`).
- **Lookup vs. Management Read:** `*:lookup` grants dropdown/reference resolution (`GET /api/v1/.../lookup`) without exposing full management tabs or sensitive fields (e.g., supplier bank details).
- **Controls-Driven UX:**
  - Makers see handoff verbs (`Submit for Approval`) rather than disabled `Approve` buttons.
  - Checkers/Releasers see inline control evidence pinned at the top of the Detail Drawer (3-way match, delegated limit, recent bank-detail changes) with left accent borders.
  - Record-level ("soft") SoD replaces `Approve` on self-authored records with a calm inline explanation and a one-click `Request Review` action.

### 3.2 UI-Shaped Read Endpoints
| Endpoint | Auth | Contract |
| :--- | :--- | :--- |
| `GET /api/v1/me/capabilities` | Authenticated | Returns resolved module grants, effective `module:resource:action` set, `controlRole` tags, `access_tier` visibility flags, entity `governanceMode`, and active UI profile so the shell and workbenches compose deterministically with zero speculative `403`s. |
| `GET /api/v1/workbench/summary` | Authenticated | Returns permission-filtered headline KPI metrics (3–4 cells), rolled-up *Needs Attention* queue items across permitted modules, and workspace status summaries for the Home Workbench. |
| `POST /api/v1/<module>/.../preview` | Module permission | Dry-run preview returning affected records, totals, reversibility, and the exact resulting `Entry.Books` journal lines (`Dr / Cr`) for the Review-Before-Commit drawer. |

### 3.3 Orthogonal Account Data Scoping (`access_tier`)
Account visibility stays outside feature RBAC (`permissions.js`) to avoid combinatorial explosion:
- Accounts carry an orthogonal `access_tier` (`general`, `payroll`, `banking`, `executive`).
- Payroll posts aggregated summary journals via a `Payroll Clearing` account.
- Cross-tier journals render **masked contra lines** for restricted viewers so displayed debits always equal credits without leaking restricted account names/balances.
- Statutory whole-entity reports either require full CoA visibility or roll restricted tiers into an anonymized summary line.

---

## 4. Visual, Interaction & Accessibility Standards (Wave 4)

### 4.1 Layout, Spacing, Type & Color Tokens
- **Layout:** Fixed-width left sidebar + fluid Workbench main pane; `max-width`-constrained forms (`320–500 px`), drawers, and dialogs; two-column Settings layout (left label/description + constrained right controls).
- **Spacing scale (non-linear, 16 px base):** `4, 8, 12, 16, 24, 32, 48, 64, 96, 128, 192, 256, 384, 512, 640, 768 px`.
- **Type scale:** Fixed `px`/`rem` scale (never `em` for font size); two core weights (`400`/`500` normal, `600`/`700` bold/semibold); prose constrained to `45–75` characters per line; tabular numerals right-aligned on currency/numeric columns.
- **Color scales:** Upfront HSL neutral and semantic scales (`100–900`); no pure `#000000` text; flipped light-tint status badges (≥ 4.5:1 contrast); color never used as the sole indicator of meaning.

### 4.2 Interaction Ergonomics & Forms
- **Keyboard-only & deep-linked state:** Full `Tab`/`Shift-Tab`, arrow, `Escape`, and focus-restoration support across every table, tab strip, modal, and drawer; active entity, tab, filters, sort order, and open drawer ID encoded in the URL.
- **Form safety:** Persistent left-aligned labels above inputs; five explicit field states (Default, Focus, Filled/Read-Only/Disabled, Error, Validated); forgiving input normalization; preserve user input on error; **never pre-fill financially risky defaults** (e.g., fixed-asset disposal proceeds, tax overrides, payment-release bank accounts).
- **Destructive-action hierarchy:** In-page destructive triggers use secondary/tertiary styling; bold solid red styling is reserved strictly for the final confirmation button inside the Review-Before-Commit drawer/dialog, with `Cancel` as the safe default.

---

## 5. Strangler Fig Migration & Wave 4 Release Gates

Legacy screens in `public/` are replaced incrementally behind parallel routes talking to the same `/api/v1` APIs and retired (redirected and deleted) once their replacement Workbench passes all **five release gates**:

1. **Krug's 7-Point Trunk Test:** Every authenticated Canonical Screen passes Site ID, Active Context, Page Name, Primary Sections, Local Navigation, "You Are Here", and Search checks across Maker, Checker, Releaser, and Read-Only modes; the Unauthenticated Auth Shell intentionally omits persistent sidebar/local navigation under the stripped-navigation rule while passing Site ID, Environment Context, and Page Name clarity.
2. **Nielsen's 10 Usability Heuristics:** Zero unresolved severity-3 (major) or severity-4 (catastrophe) findings across all 14 Canonical Screens (including Sign In, Session Expired, and First-Time Setup / Password Reset).
3. **WCAG 2.2 Level AA (POUR):** Zero critical/serious automated accessibility violations (e.g., axe-core in Playwright) across desktop and narrow viewports on all 14 Canonical Screens (including the Auth Shell), plus a manual keyboard-only walkthrough (tab order, password toggle, focus trap/restoration, `Escape`, visible focus rings, `aria-live` status updates).
4. **3-User DIY Usability Test:** Task-based 15–30 minute walkthroughs across representative roles (Personal/Household, Operational Clerk, Approver/Controller) with top friction resolved before retirement.
5. **Visual, Token & Combinatorial Invariant Gate:** Zero off-scale spacing/hex tokens, zero `em` font sizing, zero `#000000` text, zero unwired chrome, and full pass of the combinatorial UI capability fuzz suite (`test/ui-capability-fuzz.test.js`) across all valid per-module permission states.
