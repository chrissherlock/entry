# Entry.ERP v2.0 Daintree — Top Context Bar Specification

| Metadata | Details |
|---|---|
| **Document ID** | `SPEC-UX-TOPBAR-001` |
| **Status** | Canonical (Implemented & Verified in CI) |
| **Version** | `1.0` |
| **Date** | `2026-12-31` |
| **Owner** | Entry.ERP UX Architecture & Accessibility |
| **Parent Specification** | [Entry UX/UI Architecture Specification](entry-ux-architecture-spec.md) |
| **Implementation Sources** | `apps/shell/public/v2/index.html`, `apps/shell/public/v2/v2-shell.css`, `apps/shell/public/v2/v2-shell.js`, `packages/shared-ui/tokens.css` |
| **Automated Verification** | `tests/browser/v2-responsive.spec.js`, `test/architecture/accessibility/ui-responsive-and-layout.test.js` |

---

## 1. Purpose & Design Philosophy

The **v2.0 Daintree Top Context Bar** (`<header class="v2-topbar" role="banner">`) is the permanent orientation and safety anchor across all 16 Canonical Screens in Entry.ERP. It answers four critical operator questions in a single glance without competing with the active accounting workbench below it:

1. **Where am I and how do I navigate?** (Sidebar toggle + Brand home link)
2. **Which tenant, currency, and environment am I mutating?** (Workspace context name + Environment tag)
3. **Under what authority and perspective am I acting?** (Duty badge/switcher + Regular/Accountant View switcher)
4. **How do I access help, theme, preferences, or sign out?** (Help link, Theme toggle, Account menu popover)

### Design Principles
- **Quiet Enterprise Aesthetic:** Status and duty tags use crisp `6px` rounded bordered containers with `6px` semantic status dots—never puffy pill badges, never saturated background fills that distract from financial figures, and never dark-mode muddy brown fills.
- **Strict Single-Row Desktop Guarantee:** On wide desktop viewports (`> 1080px`), the top bar uses CSS Grid (`grid-template-areas: "brand context duty user"`) and **must remain a single horizontal row (`height <= 68px`)**. Right-hand utility controls never drop onto a second row on the left.
- **Deterministic Container-Queried CSS Grid Reflow (Zero `flex-wrap` Drift):** Rather than relying on unpredictable `flex-wrap` + `order` hacks, `.v2-topbar-container` establishes a CSS container (`container-type: inline-size; container-name: topbar;`) so `.v2-topbar` transitions atomically between explicit `grid-template-areas` at `<= 1080px` (2-tier grid with an unbroken full-width hairline) and `<= 560px` (3-tier phone grid). Workspace context can **never** sneak onto Row 1 beside the user menu.
- **Maximum Accessibility (WCAG 2.2 AA/AAA):** Every interactive control is a native `<button>` or `<a>`, keyboard-operable, labeled for screen readers, high-contrast (`>= 12.8:1` Dark / `16.4:1` Light), and sized to `>= 44×44px` on primary touch targets.
- **Strict CSP Compliance:** Zero inline `onclick`/`style` attributes and zero `<script>`/`<foreignObject>` elements in SVGs.

---

## 2. Visual Anatomy & 4-Region Architecture

![Entry.ERP v2.0 Daintree — Top Bar Anatomy (Light & Dark)](wireframes/v2-topbar/topbar-anatomy-desktop.svg)

The top bar is strictly bounded to **four flexbox regions** inside `<header class="v2-topbar" role="banner">`. No workbench may inject ad-hoc fifth regions or module-specific buttons into the global top bar (module actions belong inside the workbench header/toolbar).

| Region | Class / ID | Flex Sizing (`> 960px`) | Responsibility |
|---|---|---|---|
| **Region 1** | `.v2-topbar-region--brand` | `flex: 0 0 auto` | Sidebar collapse/drawer toggle (`#v2-sidebar-toggle`) and Brand Home link (`#v2-brand-home`). |
| **Region 2** | `.v2-topbar-region--context` (`#v2-system-context`) | `flex: 1 1 auto; min-width: 0; justify-content: center` | Active tenant name + functional currency (`#v2-system-name`) and environment tag (`#v2-env-badge`). Absorbs viewport width pressure via `text-overflow: ellipsis`. |
| **Region 3** | `.v2-topbar-region--duty` | `flex: 0 0 auto` | Active sign-in duty indicator/switcher (`#v2-duty-badge`) and perspective switcher (`#v2-view-indicator`). |
| **Region 4** | `.v2-topbar-region--user.v2-user-menu-wrap` | `flex: 0 0 auto` | User Manual link (`#v2-help-btn`), Light/Dark theme toggle (`[data-theme-toggle]`), and Account menu trigger + popover (`#v2-user-menu-btn`, `#v2-user-menu`). |

---

## 3. Component-by-Component Functional Specification

The numbered items below match callout pins **①–⑨** in [`topbar-anatomy-desktop.svg`](wireframes/v2-topbar/topbar-anatomy-desktop.svg).

### ① Sidebar Collapse / Mobile Drawer Toggle (`#v2-sidebar-toggle`)
- **Element:** `<button type="button" id="v2-sidebar-toggle" class="v2-icon-btn">`
- **Visual:** `44×44px` bordered icon button containing a `20×20px` sidebar-panel SVG (`aria-hidden="true"`).
- **Desktop Behaviour (`> 960px`):** Collapses or expands the persistent left navigation sidebar (`#v2-sidebar`) and resizer (`#v2-sidebar-resizer`), persisting the user's collapse preference in `localStorage`.
- **Compact Behaviour (`<= 960px`):** Opens or closes the fixed-overlay mobile navigation drawer (`width: min(300px, 86vw); z-index: 60`) and translucent backdrop (`#v2-sidebar-backdrop`).
- **Keyboard Shortcut:** `Ctrl+\` (Windows/Linux) or `⌘\` (macOS).
- **ARIA Contract:** `aria-controls="v2-sidebar"`, live `aria-expanded="true|false"`, and dynamic `aria-label` (`"Hide navigation sidebar"` / `"Show navigation sidebar"`).

### ② Brand Home Link (`#v2-brand-home`)
- **Element:** `<a href="/v2/" class="v2-brand" id="v2-brand-home">`
- **Visual:** `28×28px` (`24×24px` at `<= 520px`) Entry brand mark (`/erp-shared/entry-logo.svg`) paired with bold `Entry.ERP` wordmark; minimum `44px` interactive height.
- **Behaviour:** Navigates to the v2 Overview workbench (`/v2/`).
- **ARIA Contract:** The `<img>` uses `alt=""` (decorative) so screen readers announce `"Entry.ERP, link"` once instead of duplicating image alt text.

### ③ Active Workspace Context Name (`#v2-system-name`)
- **Element:** `<span id="v2-system-name" class="v2-context-name">`
- **Visual:** Semibold `var(--text-sm)` text displaying `<Tenant Name> (<Functional Currency>)` — for example `Development system (AUD)`.
- **Overflow Contract:** `min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;` so long company names gracefully truncate without forcing a line wrap or horizontal scroll.
- **Purpose:** Prevents cross-tenant posting mistakes when an accountant or bookkeeper manages multiple entities.

### ④ Environment Status Tag (`#v2-env-badge`)
- **Element:** `<span id="v2-env-badge" class="v2-topbar-tag v2-topbar-tag--prod|test|dev">`
- **Visual:** Non-interactive `6px` bordered enterprise tag with a `6px` circular status dot (`::before`) and uppercase label:
  - `PROD` — Emerald dot (`#10B981` Light / `#34D399` Dark)
  - `TEST` — Amber dot (`#D97706` Light / `#F59E0B` Dark)
  - `DEV` — Blue dot (`#2563EB` Light / `#60A5FA` Dark)
- **Non-PROD Safety Strip:** When the environment is not `PROD`, `#v2-env-strip` (rendered directly above `.v2-topbar` with `role="status" aria-live="polite"`) becomes visible as a high-visibility warning strip so operators cannot mistake a test/sandbox tenant for live books.

### ⑤ Active Duty Indicator / Switcher (`#v2-duty-badge`)
- **Element:** `<button type="button" id="v2-duty-badge" class="v2-topbar-tag v2-topbar-tag--admin|operator [v2-topbar-tag--interactive]">`
- **Visual:**
  - **Admin Duty** (`v2-topbar-tag--admin`): Amber status dot (`#D97706` / `#F59E0B`) + `Admin Duty` (or `Admin Duty ⇄` when switchable).
  - **Operator Duty** (`v2-topbar-tag--operator`): Neutral slate dot (`#64748B` / `#94A3B8`) + `Operator` (or `Operator ⇄` when switchable).
- **Behaviour:** Reflects Entry's strict Separation of Duties boundary between **System Administration** (user/role/tenant configuration) and **Operational Accounting** (journals, bills, payroll, banking). For dual-duty users, clicking switches duty via the authenticated duty-switch API and reloads the capability-projected navigation; for single-duty users, it remains non-interactive without the `⇄` affordance.

### ⑥ Perspective View Switcher (`#v2-view-indicator`)
- **Element:** `<button type="button" id="v2-view-indicator" class="v2-topbar-tag v2-topbar-tag--operator v2-topbar-tag--interactive" hidden>`
- **Visual:** Slate status dot + `Regular View ⇄` or `Accountant View ⇄`.
- **Behaviour:** Shown only for operational business-book sessions where perspective switching applies (hidden on personal-only books or admin-only sessions). Toggles terminology and accounting density between plain-language business labels (*Regular View*) and double-entry accounting terminology (*Accountant View*), announcing the switch via `#v2-status-live`.

### ⑦ Help & User Manual Link (`#v2-help-btn`)
- **Element:** `<a href="/manual/index.html" target="_blank" rel="noopener noreferrer" id="v2-help-btn" class="v2-icon-btn">`
- **Visual:** `44×44px` bordered icon button with `20×20px` question-circle SVG (`aria-hidden="true"`).
- **Behaviour:** Opens the Entry.ERP User Manual in a new tab safely (`rel="noopener noreferrer"`).
- **Phone Adaptation (`<= 520px`):** Hidden on the primary bar at `<= 520px` to preserve `44px` touch targets and prevent crowding on `360px` screens; the **User Manual** remains directly accessible inside `#v2-user-menu`.

### ⑧ Theme Toggle (`[data-theme-toggle]`)
- **Element:** `<button type="button" class="v2-icon-btn" data-theme-toggle aria-label="Switch Theme">`
- **Visual:** `44×44px` bordered icon button displaying a sun or moon SVG icon matching the target theme.
- **Behaviour:** Switches `document.documentElement.dataset.theme` between `'light'` and `'dark'`, persists the choice, and defaults to `prefers-color-scheme` when unset.

### ⑨ User Account Menu Button & Popover (`#v2-user-menu-btn`, `#v2-user-menu`)
- **Elements:** `<button type="button" id="v2-user-menu-btn" class="v2-btn v2-btn--secondary" aria-haspopup="menu" aria-expanded="false">` + `<div id="v2-user-menu" class="v2-popover" role="menu" hidden>`
- **Visual:** Minimum `44px` height button displaying `<span id="v2-user-label">` (with fluid `cqi` width + ellipsis) and a disclosure caret (`▾`). At `@container topbar (max-width: 440px)` (all portrait phones), or whenever available space would cut off **more than 50% of the user's display name** (`effectiveAvailable < fullWidth * 0.5`), `#v2-user-menu-btn` switches cleanly to a `20×20` user-circle icon + `▾` while preserving the full name in `aria-label` and `title` (WCAG 4.1.2).
- **Popover Menu Items (`role="menuitem"`, each `min-height: 44px`):**
  1. **My Preferences** (`#settings`)
  2. **Switch to v1.0 Kosciuszko (Classic)** (`/erp`)
  3. **Interactive Tutorials** (`/tutorials`)
  4. **User Manual** (`/manual/08-entry-erp-suite-and-apps.html`)
  5. **Sign Out** (`#v2-signout-btn`, calls session sign-out endpoint)
- **Dismissal:** Closes on `Escape` (returning focus to `#v2-user-menu-btn`), clicking outside `.v2-user-menu-wrap`, or selecting a menu item.

---

## 4. Visual States, Tag Tokens & Popover Specification

![Entry.ERP v2.0 Daintree — Status Tags, Interactive States & Account Popover](wireframes/v2-topbar/topbar-states-and-tags.svg)

| Component / State | Light Mode Background / Border / Text | Dark Mode Background / Border / Text | Text Contrast Ratio |
|---|---|---|---|
| **Topbar Surface** | `#FFFFFF` / `#CBD5E1` / `#0F172A` | `#0F172A` / `#334155` / `#F8FAFC` | `17.9:1` / `17.9:1` (AAA) |
| **Quiet Tag (Default)** | `var(--ux-surface-subtle)` / `var(--ux-border-strong)` / `var(--ux-text-primary)` | `#162033` / `#2B3B55` / `#E2E8F0` | `16.4:1` / `12.8:1` (AAA) |
| **Interactive Tag (`:hover`)** | `var(--ux-surface)` / `var(--ux-accent)` / `var(--ux-text-primary)` | `#1E293B` / `#60A5FA` / `#F8FAFC` | `17.9:1` / `14.1:1` (AAA) |
| **Interactive Tag (`:focus-visible`)** | `outline: 2px solid var(--ux-accent); outline-offset: 2px` | `outline: 2px solid #60A5FA; outline-offset: 2px` | High-contrast `>= 4.5:1` non-text |
| **Icon Button (`.v2-icon-btn`)** | `44×44px`, `border-radius: 8px`, `1px solid var(--ux-border)` | `44×44px`, `#162033`, `1px solid #334155` | `>= 12:1` icon contrast |

---

## 5. Responsive Breakpoints & Live Window-Resize Adaptation

![Entry.ERP v2.0 Daintree — Top Bar Responsive Breakpoint Matrix](wireframes/v2-topbar/topbar-responsive-breakpoints.svg)

### 5.1 Container-Queried CSS Grid Breakpoint Matrix

| Band | Container Query / Media Query | Target Devices / Viewports | CSS Grid `grid-template-areas` & Geometry Contract |
|---|---|---|---|
| **Band 1: Wide Desktop** | `@container topbar (> 1080px)` | `1280×720`, `1366×768`, `1440×900`, `1920×1080`, iPad Pro Landscape (`1194×834`) | **Single row:** `"brand context duty user"` (`auto minmax(0, 1fr) auto auto`, `height <= 68px`). Padding `8px 20px`, column-gap `16px`. |
| **Band 2: Compact Desktop & Tablet** | `@container topbar (max-width: 1080px)` (`641px – 1080px`) | `1024×768`, `800×600`, iPad Mini (`768×1024` / `1024×768`), iPad Pro Portrait (`834×1194`), landscape phones (`667×375`–`915×412`) | **Deterministic 2-row Grid:** Row 1 `"brand . user"` (brand flush left, user flush right), Row 2 `"context context duty"` (`column-gap: 0` and `align-self: stretch` so `border-top` forms one continuous razor-straight hairline; `context` left, `duty` right). |
| **Band 3: Phone Portrait (Option A Single-Row)** | `@container topbar (max-width: 640px)` | Compact Android (`360×800`), iPhone SE (`375×667`), iPhone 14/15 (`390×844`), Pixel 7 (`412×915`) | **True Single-Row `56px` Bar (`"brand . user"`):** `#v2-help-btn` and the context/duty regions fold cleanly out of the top bar into the **slide-over navigation drawer header (`#v2-sidebar-context`)** and **Account menu popover (`#v2-menu-context`)**, while `#v2-env-strip` continues to render above the bar for non-PROD environments. |
| **Band 4: Short Landscape** | `@media (max-height: 450px) and (orientation: landscape)` | Phones rotated sideways (`667×375`, `800×360`, `844×390`, `915×412`) | Compacts vertical padding (`6px 12px`) to preserve vertical workbench height while keeping `44×44px` primary touch targets. |

### 5.2 Live Window-Resize & Orientation State Synchronization
Handled in `apps/shell/public/v2/v2-shell.js` with zero page reload and zero inline styles:
- `window.matchMedia('(max-width: 960px)')` detects crossing between desktop and compact/tablet bands.
- `ResizeObserver(document.documentElement)` and `orientationchange` recalculate viewport band telemetry (`data-v2-viewport-band="phone|tablet|compact|desktop"` on `<html>`) and table scroll affordances (`data-scrollable`).
- **Desktop → Compact (`<= 960px`):** Auto-collapses the sidebar, sets `aria-expanded="false"`, and switches `.v2-body` to `.v2-body--compact` so the sidebar renders as a fixed overlay drawer on demand.
- **Compact → Desktop (`> 960px`):** Immediately hides `#v2-sidebar-backdrop`, exits overlay mode, and restores the user's persisted desktop sidebar state (`expanded` by default).

---

## 6. WCAG 2.2 AA/AAA Accessibility Architecture

![Entry.ERP v2.0 Daintree — Top Bar WCAG 2.2 AA/AAA Accessibility Map](wireframes/v2-topbar/topbar-wcag-accessibility-map.svg)

### 6.1 Success Criteria Conformance Matrix

| WCAG 2.2 Criterion | Level | How the Top Bar Satisfies It |
|---|---|---|
| **1.1.1 Non-text Content** | A | Brand logo uses `alt=""` (adjacent text `"Entry.ERP"` provides the accessible name); all inline button SVGs carry `aria-hidden="true"` and rely on button `aria-label` or visible text. |
| **1.3.1 Info & Relationships** | A | Wrapped in semantic `<header class="v2-topbar" role="banner">`, preceded by `.v2-skip-link` targeting `<main id="v2-main-content" tabindex="-1">`. Popover uses `role="menu"` and `role="menuitem"`. |
| **1.4.1 Use of Color** | A | Every colored status dot (`#10B981`, `#D97706`, `#2563EB`, `#64748B`) is strictly decorative (`::before`) and always paired with an explicit text label (`PROD`, `TEST`, `DEV`, `Admin Duty ⇄`, `Regular View ⇄`). |
| **1.4.3 / 1.4.6 Contrast (Minimum & Enhanced)** | AA / **AAA** | Primary topbar text achieves `17.9:1` (Light & Dark); quiet enterprise tags achieve `16.4:1` (Light) and `12.8:1` (Dark), exceeding both `4.5:1` (AA) and `7.0:1` (AAA). Zero `#000000` pure black. |
| **1.4.10 Reflow** | AA | Zero horizontal document overflow (`scrollWidth <= clientWidth`) verified down to `360px` and at `400%` zoom via the 2-tier flexbox reflow and `text-overflow: ellipsis` on workspace/user labels. |
| **1.4.11 Non-text Contrast** | AA | All icon buttons, tag borders, and focus outlines maintain `>= 3:1` contrast against adjacent surfaces in both Light and Dark themes. |
| **2.1.1 Keyboard & 2.1.2 No Keyboard Trap** | A | Every interactive control is a native `<button>` or `<a>`. `Tab`/`Shift+Tab` moves sequentially through `Tab 0` (Skip Link) → `Tab 1..7`. `Escape` closes the user menu popover and mobile sidebar drawer cleanly. |
| **2.1.4 Character Key Shortcuts** | A | Sidebar toggle shortcut (`Ctrl+\` / `⌘\`) requires a modifier key, preventing accidental single-key activation by speech-input users. |
| **2.4.1 Bypass Blocks** | A | `.v2-skip-link` is the very first focusable element in `<body>`, revealing on `:focus` with a `2px` focus ring and jumping directly to `#v2-main-content`. |
| **2.4.7 / 2.4.11 / 2.4.13 Focus Visible & Appearance** | AA / **AAA** | Every interactive control renders a `2px` solid `:focus-visible` ring with `2px` offset (`--ux-focus-ring` / `--ux-accent`), never obscured by sticky headers or overflow clipping. |
| **2.5.8 / 2.5.5 Target Size (Minimum & Enhanced)** | AA / **AAA** | All primary topbar buttons (`#v2-sidebar-toggle`, `#v2-brand-home`, `#v2-help-btn`, `[data-theme-toggle]`, `#v2-user-menu-btn`, and all 5 `#v2-user-menu` items) enforce `min-height: var(--target-min)` (`44px`) and `min-width: 44px`. |
| **3.2.1 On Focus & 3.2.3 Consistent Navigation** | A / AA | Focusing any topbar control never triggers a navigation or duty switch; all 4 regions remain in identical semantic order across all 16 Canonical Screens. |
| **4.1.2 Name, Role, Value & 4.1.3 Status Messages** | A / AA | `aria-expanded` synchronizes live on `#v2-sidebar-toggle` and `#v2-user-menu-btn`; theme, duty, and view changes announce politely via `#v2-status-live` (`role="status" aria-live="polite"`). |

### 6.2 Motion & Security Constraints
- **Reduced Motion (`2.3.3`):** Respects `@media (prefers-reduced-motion: reduce)` from `packages/shared-ui/tokens.css`, disabling hover/border transitions for motion-sensitive users.
- **Strict CSP:** Zero inline JS handlers and zero inline `<style>` injections; all SVG wireframes in this specification contain zero `<script>` or `<foreignObject>` tags.

---

## 7. Automated Verification & Regression Gates

Every change to `apps/shell/public/v2/index.html`, `v2-shell.css`, or `v2-shell.js` is continuously gated in GitHub Actions (`Cross-Cutting: Playwright Browser E2E` and `Cross-Cutting: Security, Auth, UX & Shared`):

1. **Multi-Device Topbar Geometry (`tests/browser/v2-responsive.spec.js` — `AC-03.1`):**
   - Verifies all **18 viewports** (Compact Android `360×800`, Pixel 7 `412×915`, iPhone SE `375×667`, iPhone 14/15 `390×844`, iPad Mini `768×1024`, iPad Pro 11" `834×1194` in portrait & landscape, plus `800×600`, `1024×768`, `1280×720`, `1366×768`, `1440×900`, `1920×1080`).
   - Asserts `scrollWidth <= clientWidth + 1` on every viewport.
   - Asserts `#v2-sidebar-toggle` bounding box is `>= 44×44px`.
   - Asserts `#v2-user-menu-btn` stays aligned on the **same primary top row** as `#v2-sidebar-toggle` (`|userBox.y - toggleBox.y| <= 12px`) and within the right edge (`userBox.x + userBox.width <= viewport.width + 1`).
   - Asserts desktop viewports (`>= 1024px`) keep `.v2-topbar` strictly **single-row** (`topbarBox.height <= 68px`).
2. **Single-Session Live Resize (`tests/browser/v2-responsive.spec.js` — `AC-03.2`):**
   - Resizes a live authenticated session without reload across `1440×900` → `1024×768` → `800×600` → `390×844` → `844×390` → `768×1024` → `1440×900`, asserting `aria-expanded`, `data-v2-viewport-band`, zero overflow, and clean mobile-drawer open/dismiss transitions.
3. **Static Architecture & A11y Guard (`test/architecture/accessibility/ui-responsive-and-layout.test.js`):**
   - Verifies responsive breakpoints, overlay drawer rules, and CSP-safe `matchMedia` / `ResizeObserver` bindings remain intact.

---

## 8. Document History

| Version | Date | Summary of Changes | Branch / Commit |
|---|---|---|---|
| `1.0` | `2026-12-31` | Initial canonical v2.0 Daintree Top Context Bar specification with 4 GitHub-safe SVG wireframes (anatomy, responsive breakpoints, status tags & popover, WCAG 2.2 AA/AAA accessibility map), full component contracts, and Playwright verification invariants. | `main` |
