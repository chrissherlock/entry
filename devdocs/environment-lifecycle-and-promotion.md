# Environment Lifecycle, Staged Promotion & De-Identified Cloning

This document describes the architecture for **Entry**'s ERP-style **DEV → TEST → PROD** accounting system lifecycle, signed Change Packages, de-identified cloning, visual environment distinction, and Sign-In default system selection.

---

## 1. Architecture Overview

Because Entry isolates every bookkeeping system in its own SQLite database (`data/systems/<id>.db`), configuration and transactional data can be cleanly separated across lifecycle environments:

```mermaid
flowchart LR
  PROD["Production (PROD)<br/>Clean Chrome · Emerald Badge"]
  DEV["Development (DEV)<br/>Blue/Cyan Banner"]
  TEST["Testing / UAT (TEST)<br/>Amber/Gold Banner"]

  PROD -- "Clone & De-Identify<br/>(or Structure-Only)" --> DEV
  DEV -- "1. Package & Sign<br/>2. Dry-Run Diff<br/>3. Auto-Backup + Apply" --> TEST
  TEST -- "4. UAT Verify & Sign-Off<br/>5. Dry-Run Diff<br/>6. Auto-Backup + Promote" --> PROD
```

---

## 2. System Environments, Linked Pipelines & Default System (`src/catalog.js`)

- **Environment Tiers:** `systems.environment` supports `'prod'` (default), `'test'`, and `'dev'`, alongside `is_tutorial` for guided tutorial databases.
- **Linked Pipelines:** `system_pipelines` (`id`, `name`, `description`, `created_by`, `created_at`) links a business's `DEV`, `TEST`, and `PROD` databases via `systems.pipeline_id`, enforcing staged progression (`DEV → TEST → PROD`).
- **Default System Selection:** `catalog_settings.default_system_id` lets a Catalog Admin designate the default bookkeeping system pre-selected on the Sign-In screen (falling back to the first non-tutorial `PROD` system if none is pinned).

---

## 3. Signed Change Packages & Staged Promotion (`src/change-packages.js`)

### Portable Configuration Scope
Change Packages promote **configuration only** and never overwrite Production transactions or posted balances:
- `system_settings` (country, timezone, locale, date/time format, default currency)
- `accounts` (Chart of Accounts matched by `code`, preserving parent hierarchy & taxonomy; deprecated accounts with posted entries are archived instead of deleted)
- `tax_settings` & `tax_codes` (matched by `code`, resolving GL accounts by code)
- `roles` (custom roles & permission sets matched by `key`)
- `departments` (matched by `code`)
- `recurring_templates` (matched by `name`, resolving GL account codes)
- **Optional `opening_balances`:** strictly gated to **first go-live only** (rejected if the target ledger already has non-opening posted entries).

### Cryptographic Signing & Portability
- Every Change Package computes a canonical `SHA-256` checksum and an `HMAC-SHA256` signature using a persistent catalog signing secret stored in `catalog_settings`.
- Packages can be exported as `.entrypkg.json` files and imported with full checksum & HMAC tamper verification.

### Staged Governance (`DEV → TEST → PROD`)
1. **Create Package** from a `DEV` system (`status = draft`).
2. **Dry-Run Diff Preview** against `TEST` showing exact `added`, `modified`, `archived`, and `warnings`.
3. **Auto-Backup + Apply to `TEST`:** automatically writes a `.zip` backup snapshot of `TEST` before applying changes atomically (`status = applied_test`).
4. **Verify & Sign Off in `TEST`:** explicit Catalog Admin UAT verification (`test_verified_by`, `test_verified_at`, `status = verified_test`).
5. **Promote to `PROD`:** unlocked **only** after `TEST` sign-off; runs Dry-Run Diff, writes an automatic `.zip` backup snapshot of `PROD`, applies changes atomically, and logs to `promotion_history` and `catalog_audit_logs`.

---

## 4. Cloning with Data De-Identification (`src/deidentify.js`)

Any bookkeeping system (typically `PROD`) can be cloned into a `DEV` or `TEST` environment in two selectable modes:

1. **De-Identified Data Clone** (preserves 100% of double-entry balance invariants):
   - `contacts`: deterministic pseudonyms (`Vendor 001`, `Customer 001`), redacted emails (`contact001@redacted.invalid`), scrubbed phones, addresses, tax IDs, and notes.
   - `payroll_lines`: employee names pseudonymised (`Employee 001`), memos scrubbed.
   - `users`: usernames and email addresses are deterministically pseudonymised to unique non-identifying clone identifiers (for example, `sandbox-user-000001` / `.invalid` email addresses; a collision-safe alternate prefix is selected if a source value already uses that identifier), display/given/family names are pseudonymised (`Sandbox User 001`), all `sessions` wiped, copied accounts disabled, and both password-hash fields discarded. A separate bootstrap administrator is created from operator-entered fresh credentials.
   - Structured creator/actor attribution: copied `*_username` fields are pseudonymised consistently with known source users; orphaned non-system actor identifiers receive deterministic generic pseudonyms. Tenant-local user IDs, roles and historical foreign-key relationships are retained.
   - `journal_entries`, `journal_lines`, `bills`, `invoices`, `purchase_orders`, `credit_memos`, `receipt_items`: known contact names replaced with pseudonyms; emails, phone numbers, and tax numbers redacted.
   - `entry_attachments`: binary receipt/PDF files **stripped** completely.
   - `audit_logs`: replaced with a single genesis entry recording the de-identified clone source & timestamp.
2. **Structure-Only Clone:** Copies only portable configuration (CoA, Tax, Roles, Regional Settings, Departments, Recurring Templates) into a clean empty database with zero transactions, zero contacts, zero attachments, and a fresh admin password.

---

## 5. Visual Environment Distinction & UI

- **In-App Environment Banners (WCAG 2.2 Level AAA ≥ 7:1 contrast in Light & Dark modes):**
  - **PROD:** Clean, uncluttered layout with a subtle emerald `PROD` badge in the top bar.
  - **TEST:** Persistent high-contrast **Amber/Gold** top ribbon (`TEST / UAT ENVIRONMENT — Verification stage before Production`).
  - **DEV:** Persistent high-contrast **Blue/Cyan** top ribbon (`DEVELOPMENT ENVIRONMENT — Non-production sandbox`).
  - **Tutorial:** Existing **Purple** styling.
- **Sign-In Dropdown (`#auth-system`):**
  - Grouped into `<optgroup>` sections: `Production Systems`, `Testing Systems`, `Development Systems`, `Tutorial Systems`.
  - Colour-coded `<option>` items and active `<select>` control for `PROD` (emerald/neutral), `TEST` (amber/gold), `DEV` (blue/cyan), and `Tutorial` (purple).
  - Pre-selects the Catalog Admin's configured Default System.

## Release Tagging and Environment Promotion Rule (`#925`)

1. Tag every tested `main` commit intended for promotion with an annotated semantic tag (`v<major>.<minor>.<patch>`).
2. Deploy the tagged commit to `DEV` first, validate in `TEST` (`Verify in TEST`), and promote that exact tag to `PROD`.
3. Never promote untagged or failing-CI commits to `PROD`.
