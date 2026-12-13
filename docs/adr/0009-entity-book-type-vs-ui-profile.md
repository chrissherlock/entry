# ADR-0009: Separate Entity/Book Accounting Context from UI Profile & Display Preferences

- **Status:** Accepted & Implemented
- **Date:** 2026-12-14
- **Tracks:** Issue `#60`

## Context

Earlier dual-UI plans conflated legal/accounting book context (`BUSINESS` vs. `PERSONAL`) with UI presentation preferences (`show_accounting_details`), while asserting an absolute "zero backend functionality loss across profiles" criterion. Household books and GST-registered companies differ in statutory tax registrations, governance requirements, and valid workflows—and a display toggle must never elevate permissions or expose restricted records.

## Decision

1. **Five Separate Dimensions (`src/models/shared/book-context-policy.js`):**
   - `entityType`: `INDIVIDUAL_HOUSEHOLD` | `SOLE_TRADER` | `COMPANY_PTY_LTD` | `TRUST` | `PARTNERSHIP`
   - `bookPurpose`: `HOUSEHOLD` | `BUSINESS_OPERATING` | `INVESTMENT_PORTFOLIO` | `TUTORIAL_SANDBOX`
   - `jurisdiction` & `taxRegistrations`: `{ gstRegistered, paygWithholdingRegistered, fbtRegistered }`
   - `governanceMode`: `SINGLE_OWNER` | `DUAL_DUTY_MAKER_CHECKER`
   - `uiPreferences` *(presentation only)*: `uiProfile` (`SIMPLIFIED_PERSONAL` | `FULL_ACCOUNTING`) + `showAccountingDetails`

2. **Explicit Supported / Unsupported Workflow Matrix (Replaces "Zero Functionality Loss"):**

| Workflow | `HOUSEHOLD` | `BUSINESS_OPERATING` | `INVESTMENT_PORTFOLIO` | Tax Registration Prerequisite |
| :--- | :---: | :---: | :---: | :--- |
| Core Double-Entry & Bank Reconciliation | Supported | Supported | Supported | None |
| Novated Lease Packaging | Supported | Supported | Unsupported | None |
| Commercial AASB 16 Leases | Unsupported | Supported | Supported | None |
| GST / BAS Lodgement | Unsupported | Supported | Unsupported | `gstRegistered: true` |
| Payroll / STP Execution | Unsupported | Supported | Unsupported | `paygWithholdingRegistered: true` |

3. **Strict Authorization Independence:**
   - `evaluateWorkflowAccess()` computes `supportedForBook` and `authorized` strictly from `bookContext` and RBAC `actorPermissions`.
   - Toggling `uiProfile` or `showAccountingDetails` affects `presentation` (`terminology`, `showDebitsCredits`) **only** and can never grant permissions or bypass entity/tax boundaries.

4. **Migration from Legacy `PERSONAL` / `BUSINESS` Profiles:**
   - `migrateLegacyBookProfile('PERSONAL')` maps to `INDIVIDUAL_HOUSEHOLD` / `HOUSEHOLD` / `SINGLE_OWNER` + `SIMPLIFIED_PERSONAL` UI profile.
   - `migrateLegacyBookProfile('BUSINESS')` maps to `COMPANY_PTY_LTD` / `BUSINESS_OPERATING` / `DUAL_DUTY_MAKER_CHECKER` + `FULL_ACCOUNTING` UI profile.
