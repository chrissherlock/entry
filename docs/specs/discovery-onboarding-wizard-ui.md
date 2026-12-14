# Discovery & Onboarding Wizard UI — Technical Specification

> **Document Level:** Level 4 (Technical Specification)
> **Extends:** [ADR-0009](../adr/0009-entity-book-type-vs-ui-profile.md), [ADR-0012](../adr/0012-per-module-rbac-and-cross-module-sod-conflict-matrix.md)
> **Companion Engine:** `src/models/core/onboarding.js`, `src/controllers/core.js`
> **Date:** 2026-12-14

---

## 1. Goals & Architectural Invariants

1. **Unified ERP-Level Wizard (`/onboarding`) + Post-Cutover Module Calibration:**
   - Initial onboarding runs as one cohesive wizard at `/onboarding` (`DISCOVERY → CALIBRATING → READY_FOR_CUTOVER → LIVE`), dynamically rendering only the question cards for **enabled ERP modules** that the signed-in user is authorized to access.
   - Enabling a new module later on an already-`LIVE` system (e.g., enabling `Entry.Investments` on `Personal Finances (PROD)`) **never** re-runs full system cutover; instead, it surfaces a non-blocking **New Module Ready for Calibration** banner allowing the user to add that module's opening anchors to the **Refinement Queue** or mark it calibrated from `$0.00`.
2. **Per-Module RBAC Filtering (`ADR-0012`):**
   - Discovery is collaborative in multi-user business ERPs, but strictly scoped by `erp.db` (`user_module_grants`):
     - Users can view and edit Discovery items **only** for modules where they hold `operator`, `approver`, or `owner` (read-only if `viewer`; hidden if `none`).
     - Attempting to upsert a Discovery item for an unauthorized `targetModule` returns `403 MODULE_DISCOVERY_FORBIDDEN`.
     - Committing **Starter Cutover** (`POST /api/v1/core/onboarding/sessions/:bookId/cutover`) or posting a **Refinement True-Up** (`POST /api/v1/core/onboarding/sessions/:bookId/refinements/:baselineItemId/resolve`) requires `opening_balances.manage` or `books` `approver`/`owner` (`403 CUTOVER_PERMISSION_REQUIRED`), because both actions post balanced journals in `Entry.Books`.
3. **Smart, Non-Blocking Triggers:**
   - **New / Empty System (`journalCount === 0` and state `!== 'LIVE'`):** Displays a dismissible banner in `/erp` and Entry.Books inviting the user to **Start Discovery** (or **Resume Discovery** if in progress).
   - **Existing / LIVE System:** Never forces a redirect or duplicates historical opening balances; users can open `/onboarding` anytime in **Calibration / Refinement Mode** to resolve pending estimates or calibrate newly enabled modules.

---

## 2. API Additions (`src/controllers/core.js`)

| Endpoint | Method | Auth / RBAC | Purpose |
| :--- | :---: | :--- | :--- |
| `/api/v1/core/onboarding/status` | `GET` | `requireAuth` | Lightweight banner & launcher probe returning `{ bookId, state, hasSession, isEmptyBooks, pendingRefinementsCount, enabledModules, uncalibratedModules, canCommitCutover }`. |
| `/api/v1/core/onboarding/sessions/:bookId` | `GET` | `requireAuth` | Returns session, scorecard, and **per-module RBAC-filtered** `items`, `questionPack`, `detectedPatterns`, and `refinementQueue`, plus `canCommitCutover` and `editableModules`. |
| `/api/v1/core/onboarding/sessions/:bookId/items` | `POST` | `requireAuth` + module `operator+` | Upserts a Discovery item after verifying caller holds `operator`/`approver`/`owner` on `targetModule` (`403 MODULE_DISCOVERY_FORBIDDEN` otherwise). |
| `/api/v1/core/onboarding/sessions/:bookId/cutover` | `POST` | `requireAuth` + `opening_balances.manage` or `books: approver/owner` | Commits Starter Cutover (`403 CUTOVER_PERMISSION_REQUIRED` if unauthorized). |
| `/api/v1/core/onboarding/sessions/:bookId/module-calibrate` | `POST` | `requireAuth` + module `operator+` | Adds opening anchors for a newly enabled module on a `LIVE` system into the Refinement Queue, or marks the module calibrated starting at `$0.00`. |

---

## 3. UI Surfaces

1. **`/onboarding` (`public/onboarding.html` + `public/onboarding.js`):**
   - 4-step interactive stepper: **1. Start / Profile** → **2. Module Discovery Cards** (filtered by enabled modules + user's `erp.db` grants, showing `whereToLookHint`, cadence, and confidence badges) → **3. 90-Day CSV Staging & Pattern Detection** → **4. Readiness Scorecard, Starter Cutover & Post-Cutover Refinement Queue**.
2. **Shared ERP Topbar / Banner (`packages/shared-ui/erp-shell.js`):**
   - Queries `GET /api/v1/core/onboarding/status` once for authenticated sessions.
   - Renders a compact, dismissible banner below the topbar when:
     - The active system is empty or mid-Discovery (`Start / Resume Discovery → /onboarding`), OR
     - The active module is newly enabled and uncalibrated on a `LIVE` system (`Calibrate <Module> Opening Balance → /onboarding?module=<key>`).
   - Adds a **Discovery & Calibration** shortcut in the Entry.ERP Portal (`/erp`).
