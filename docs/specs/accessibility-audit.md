# Accessibility Audit Scope & Conformance Record (`#16`)

- **Audit Date:** 2026-12-07
- **Target Standard:** WCAG 2.2 (targeting Level AAA contrast and target sizes, with Level AA/AAA structural verification)
- **Public Conformance Statement:** Entry implements **WCAG 2.2 Level AAA design targets** for colour contrast (`>= 7:1` in Light and Dark themes), interactive target sizing (`>= 44×44 px`), skip links, landmark navigation, and keyboard accessibility, backed by automated verification. Full formal third-party WCAG 2.2 Level AAA certification (including multi-screen-reader VoiceOver/NVDA/JAWS sign-off across all complex operational dialogs) has **not** yet been completed; public documentation is qualified accordingly.

---

## 1. Audited Application Scope

| Page / Workflow | File(s) | Automated Checks | Keyboard / Semantics Review |
|---|---|---|---|
| Sign-In & First-Run Setup | `public/index.html`, `public/app.js` | Contrast `>= 7:1`, `44px` targets, skip links | Keyboard tab order, `role="alert"` error banners, labelled inputs |
| Chart of Accounts, Journal & Reports | `public/index.html`, `public/app.js` | Contrast, target sizing, semantic table headers | Filter pills, collapsible sections, modal focus management |
| Settings, Users, Audit & Diagnostics | `public/settings.html`, `public/settings.js` | Contrast, target sizing, `role="tablist"` / `role="tabpanel"` | Duty-aware password modal, keyboard tab navigation, `role="alert"` feedback |
| Catalog & DEV/TEST/PROD Pipelines | `public/systems.html`, `public/new-system.html` | Contrast, target sizing, breadcrumbs | Modal focus & escape-key dismissal, explicit confirmation gates |
| Interactive Tutorials | `public/tutorials.html`, `public/tutorial-shell.html` | Contrast, target sizing, keyboard separator | Keyboard-resizable split pane, ARIA live regions |

---

## 2. Automated Verification Record

Verified via `test/ledger.test.js` (*"WCAG 2.2 Level AAA compliance: >= 7:1 contrast in Light & Dark modes, 44px targets, skip links, breadcrumbs, and keyboard separator"*):
- Light and Dark theme foreground/background colour pairs pass WCAG 2.2 Level AAA enhanced contrast (`>= 7:1`).
- Primary interactive controls enforce `44px` minimum hit-target sizing (WCAG 2.2 SC 2.5.5 / 2.5.8).
- Skip-to-main-content links, semantic `<nav>`/`<main>` landmarks, breadcrumbs, and keyboard-operable split-pane separators are present.
- Global API error banners (`public/api-client.js`) use `role="alert"` and `aria-live="assertive"`.

---

## 3. Manual Keyboard & Screen-Reader Caveats / Remediation Queue

| Priority | Area | Finding / Caveat | Planned Remediation |
|---|---|---|---|
| **P1** | Screen-reader end-to-end pass | Formal VoiceOver (macOS) and NVDA (Windows) walkthroughs across all Operations dialogs (Novated Leases, Loan Audit, Fixed Assets, AP/AR) remain to be recorded. | Schedule manual AT walkthrough alongside Phase 3 Operations UX redesign (`#4`). |
| **P2** | Complex data tables | Dense multi-column financial tables rely on horizontal scroll on narrow viewports (`320px` reflow, SC 1.4.10). | Maintain `.table-wrap` keyboard-scrollable containers and add concise `<caption>` / `aria-describedby` summaries during `#4`. |
| **P2** | AAA Reading Level & Help (SC 3.1.5 / 3.3.5) | Accounting terminology (e.g., contra-asset, FBT statutory formula, accrual reversal) inherently exceeds lower-secondary reading level without inline glossary popovers. | Continue linking domain screens directly to the built-in User Manual (`/manual/`) and Interactive Tutorials (`/tutorials`). |
