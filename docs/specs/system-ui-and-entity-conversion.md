# Specification: System UI Profile Switching & Entity/Governance Conversion

- **Status:** Active & Implemented
- **Date:** 2026-12-14
- **Extends:** [ADR-0009: Separate Entity/Book Accounting Context from UI Profile](../adr/0009-entity-book-type-vs-ui-profile.md)
- **Hierarchy Level:** Level 4 — Module & Integration Specification ([devdocs/README.md](../../devdocs/README.md))

---

## 1. Purpose & Core Boundary

Entry.ERP allows any live system to switch between the **Personal Finances UI** (`SIMPLIFIED_PERSONAL`) and the **Full ERP UI** (`FULL_ACCOUNTING`), and — separately — allows an **Admin Duty** user to convert the underlying legal/accounting entity context (`HOUSEHOLD` ↔ `BUSINESS_OPERATING`, tax registrations, and SoD governance mode).

Per **ADR-0009**, these two operations are **strictly decoupled**:
1. **UI Lens Switch (Lossless & Reversible):** Changes presentation terminology, layout density, and default section grouping. Never alters permissions, tax registrations, posted journals, or enabled modules.
2. **Entity / Tax / Governance Conversion (Admin Duty Only):** Explicitly updates `entityType`, `bookPurpose`, `taxRegistrations`, and `governanceMode` with a pre-flight risk scan, explicit confirmation, optional non-destructive starter Chart of Accounts additions, and immutable before/after audit diffs.

---

## 2. Persistence Model (`erp.db`)

### 2.1 System-Wide Defaults & Entity Context (`erp_settings`)
Added via backward-compatible `ALTER TABLE` migrations on `erp_settings`:

| Column | Type & Default | Purpose |
| :--- | :--- | :--- |
| `default_ui_profile` | `TEXT NOT NULL DEFAULT 'FULL_ACCOUNTING'` | System-wide default UI lens (`SIMPLIFIED_PERSONAL` \| `FULL_ACCOUNTING`). |
| `default_show_accounting_details` | `INTEGER NOT NULL DEFAULT 1` | System-wide default for the accounting-details escape hatch (`0` \| `1`). |
| `entity_type` | `TEXT NOT NULL DEFAULT 'COMPANY_PTY_LTD'` | Legal entity (`INDIVIDUAL_HOUSEHOLD`, `SOLE_TRADER`, `COMPANY_PTY_LTD`, `TRUST`, `PARTNERSHIP`). |
| `book_purpose` | `TEXT NOT NULL DEFAULT 'BUSINESS_OPERATING'` | Accounting purpose (`HOUSEHOLD`, `BUSINESS_OPERATING`, `INVESTMENT_PORTFOLIO`, `TUTORIAL_SANDBOX`). |
| `gst_registered` | `INTEGER NOT NULL DEFAULT 1` | GST/BAS registration flag (`0` \| `1`). |
| `payg_withholding_registered` | `INTEGER NOT NULL DEFAULT 1` | PAYG withholding / STP registration flag (`0` \| `1`). |
| `fbt_registered` | `INTEGER NOT NULL DEFAULT 0` | FBT registration flag (`0` \| `1`). |
| `governance_mode` | `TEXT NOT NULL DEFAULT 'DUAL_DUTY_MAKER_CHECKER'` | `SINGLE_OWNER` \| `DUAL_DUTY_MAKER_CHECKER`. |

### 2.2 Per-User Override (`user_ui_preferences`)
```sql
CREATE TABLE IF NOT EXISTS user_ui_preferences (
  user_id INTEGER PRIMARY KEY,
  ui_profile TEXT NOT NULL CHECK (ui_profile IN ('SIMPLIFIED_PERSONAL', 'FULL_ACCOUNTING')),
  show_accounting_details INTEGER NOT NULL DEFAULT 0 CHECK (show_accounting_details IN (0, 1)),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);
```
- Resolution precedence: `user_ui_preferences` (if present for the signed-in user) → `erp_settings` system default.
- Enables mixed workflows (e.g., household owner uses `SIMPLIFIED_PERSONAL` while their external accountant signs into the exact same system using `FULL_ACCOUNTING`).

---

## 3. Pre-Flight Warnings & Non-Destructive Upgrades

### 3.1 Switching `Full ERP → Personal UI` or `BUSINESS_OPERATING → HOUSEHOLD`
- Scans `books.db` for existing business-only data (posted GST/tax lines, AP bills, AR invoices, payroll runs, commercial leases).
- Emits **non-blocking warnings** (`EXISTING_BUSINESS_DATA_DETECTED`) so the user understands what data exists.
- **Zero data deletion or silent hiding:** All posted journals and active modules remain intact and reachable via **Show Accounting Details**.
- Switching `governanceMode` to `SINGLE_OWNER` while more than 1 active user exists emits a `MULTI_USER_GOVERNANCE_WARNING`.

### 3.2 Upgrading `Personal → Full ERP` (`HOUSEHOLD → BUSINESS_OPERATING`)
- Preview computes a **non-destructive list of missing starter accounts** (e.g., `2100 GST Collected`, `2110 GST Paid`, `1200 Accounts Receivable`, `2000 Accounts Payable`) and suggested modules (`payables`, `tax`, `assets`).
- Existing Chart of Accounts rows, account codes, and Posting Rules (`books-api 1.2`) are **never modified or deleted**. Only opted-in missing accounts are inserted on apply.

---

## 4. API Contracts & Governance Gates

| Endpoint | Auth / Duty | Purpose |
| :--- | :--- | :--- |
| `GET /api/v1/erp/ui-preferences` | Authenticated | Returns effective `{ uiProfile, showAccountingDetails, source: 'user_override' \| 'system_default', shellMode, terminology, starterCatalog }`. |
| `PUT /api/v1/erp/ui-preferences` | Authenticated | Sets or clears (`resetToSystemDefault: true`) the caller's per-user UI override in `erp.db`. |
| `PUT /api/v1/erp/settings/ui-default` | **Admin Duty** | Updates system-wide `defaultUiProfile` / `defaultShowAccountingDetails` in `erp_settings` and logs `erp.ui_default.updated` to `erp_audit_logs`. |
| `POST /api/v1/erp/entity-conversion/preview` | **Admin Duty** | Returns `{ currentContext, targetContext, warnings, missingStarterAccounts, suggestedModules }`. |
| `POST /api/v1/erp/entity-conversion/apply` | **Admin Duty** | Requires explicit `confirmConversion: true` (`409 CONVERSION_CONFIRMATION_REQUIRED` otherwise). Updates `erp_settings`, optionally adds opted-in missing starter accounts to `books.db`, and records before/after diff (`erp.entity_context.converted`) in `erp_audit_logs`. |
