# Entry.Books Control Account Enforcement — Implementation Plan

> **Scope:** Enforce subledger-owned **Control Accounts** in `Entry.Books` (`books.db`) so General Ledger accounts managed by Tier 3 operational modules (`Entry.Lease`, `Entry.Loan`, `Entry.Stock`, `Entry.Pay`) can only be posted to by their owning module's authenticated API events. Manual UI journals targeting control accounts are blocked by default, with a strictly audited, permission-gated override path for rare exceptions (opening balances, year-end auditor adjustments, and migration reconciliations).

---

## 1. Design Invariants

1. **Single Owning Subledger:** Every control account in `books.db` declares `is_control_account = 1` and binds to a canonical `owner_module_key` (and optionally an immutable Version 4 `owner_module_guid` once attached via Catalog Admin).
2. **Channel-Aware Enforcement:** `Entry.Books` distinguishes manual UI postings (`MANUAL_UI`) from authenticated Tier 3 module API events (`SUBLEDGER_API` via `POST /api/v1/ledger-events`), validating caller identity against `owner_module_key` / `owner_module_guid`.
3. **No Manual Reversals of Subledger Journals:** Posted journals remain immutable. Reversing a `SUBLEDGER_API` journal that touches a control account must originate from a compensating or reversal event emitted by the owning Tier 3 module—never a manual reversal inside `Entry.Books` that would cause subledger drift.
4. **Dual-Duty Governance:**
   * Changing an account's control flag, owning module, or override policy requires **Admin Duty** (`ERP Admin` or `Entry.Books Module Admin`).
   * Posting an audited manual override requires **Operational Duty** with `books:control_account_override` (mapped to `Approver`, `Owner`, or personal `Book Owner`), a structured override category, and a mandatory reason permanently attached to the journal and governance audit trail.
5. **Balance Sheet & Clearing Scope:** Control enforcement targets Balance Sheet and Clearing accounts that must tie out to subledger schedules (e.g., Lease Liability, ROU Asset, Novated Packaging Pool, Inventory Asset, Loan Principal, Payroll Clearing). Routine P&L expense/income accounts remain standard accounts unless explicitly locked by entity policy.

---

## 2. Phase 1: Schema & Forward-Only Migration (`books.db`)

Execute as a single forward-only migration through the shared SQLite migration runner (automatic pre-migration disk backup, savepoint-safe `withTransaction`, monotonic `PRAGMA user_version` bump, and SHA-256 checksum recorded in `schema_migrations`).

### 2.1 Chart of Accounts (`accounts`) Additions

| Column | Type & Constraints | Purpose |
| :--- | :--- | :--- |
| `is_control_account` | `INTEGER NOT NULL DEFAULT 0 CHECK (is_control_account IN (0, 1))` | Marks the account as controlled by a subledger. |
| `owner_module_key` | `TEXT NULL` | Canonical owning module key (e.g., `'entry.lease'`, `'entry.loan'`, `'entry.stock'`, `'entry.pay'`, `'entry.books.ar'`, `'entry.books.ap'`). |
| `owner_module_guid` | `TEXT NULL` | Optional Version 4 Module GUID pinning ownership to a specific attached module instance. |
| `allow_manual_override` | `INTEGER NOT NULL DEFAULT 1 CHECK (allow_manual_override IN (0, 1))` | Controls whether audited manual overrides are permitted on this account. |

* **Table-Level Integrity Check:** Enforce `CHECK (is_control_account = 0 OR owner_module_key IS NOT NULL)` (and corresponding service-layer validation).

### 2.2 Journal Header & Override Metadata (`journal_entries`)

Add nullable provenance and override columns to `journal_entries` (or a 1:1 `journal_control_overrides` table):

| Column | Type & Constraints | Purpose |
| :--- | :--- | :--- |
| `source_channel` | `TEXT NOT NULL DEFAULT 'MANUAL_UI'` | Origin channel: `'MANUAL_UI'`, `'SUBLEDGER_API'`, `'SYSTEM_CLOSE'`, `'MIGRATION'`. |
| `source_module_key` | `TEXT NULL` | Populated when `source_channel = 'SUBLEDGER_API'`. |
| `source_module_guid` | `TEXT NULL` | Populated with the calling module's Version 4 GUID. |
| `override_category` | `TEXT NULL` | Allow-listed category: `'OPENING_BALANCE'`, `'AUDITOR_ADJUSTMENT'`, `'MIGRATION_RECONCILIATION'`. |
| `override_reason` | `TEXT NULL` | Mandatory explanation (minimum 10 characters) when a manual override is used. |
| `override_authorized_by` | `TEXT NULL` | User ID of the authorized actor who executed the override. |
| `override_authorized_at` | `TEXT NULL` | ISO-8601 UTC timestamp of override authorization. |

### 2.3 Default Control Account Seeding

* **New Books & Templates:** Flag standard subledger-owned accounts automatically when a module is attached/provisioned:
  * `entry.lease`: Right-of-Use (ROU) Asset, Accumulated ROU Amortization, Lease Liability (Current / Non-Current), Novated Packaging Pool / Clearing.
  * `entry.loan` *(when attached)*: Loan Principal Payable / Receivable.
  * `entry.stock` *(when attached)*: Inventory Asset.
  * `entry.pay` *(when attached)*: Payroll, PAYG, Superannuation, and Novated Deduction Clearing.
* **Existing Books Backfill:** Safely flag active `entry.lease` control accounts during migration without mutating any historical posted journals.

---

## 3. Phase 2: Server-Side Validation & Enforcement (`Entry.Books`)

Centralize all enforcement inside the core journal-posting service layer so UI routes, REST APIs, CLI tools, and background workers cannot bypass control rules.

### 3.1 Core Service-Layer Guards

1. **`validateControlAccountLines(db, journalDraft, callerContext)`**
   * Fetches `is_control_account`, `owner_module_key`, `owner_module_guid`, and `allow_manual_override` for every account referenced in `journalDraft.lines`.
   * Passes immediately if no control accounts are referenced.
2. **`verifySubledgerAccountOwnership(account, callerContext)`**
   * When `callerContext.channel === 'SUBLEDGER_API'`:
     * Verifies `callerContext.moduleKey === account.owner_module_key`.
     * If `account.owner_module_guid` is set, verifies `callerContext.moduleGuid === account.owner_module_guid`.
     * Rejects cross-module writes (e.g., `entry.pay` attempting to post to an `entry.lease` Lease Liability account) with HTTP `403`.
3. **`authorizeControlOverride(account, journalDraft, callerContext)`**
   * When `callerContext.channel === 'MANUAL_UI'`:
     * Rejects by default (`403`) if `journalDraft.controlOverride` is not explicitly supplied.
     * Rejects (`403`) if `account.allow_manual_override === 0`.
     * Verifies caller holds `books:control_account_override` in `erp.db`.
     * Validates `overrideCategory` against the allow-list and enforces `overrideReason.trim().length >= 10`.
     * Stamps override metadata onto the immutable journal header and emits an audit event to `erp.db`.
4. **`assertReversalOrigin(originalJournal, callerContext)`**
   * Blocks manual one-click reversals inside `Entry.Books` when `originalJournal.source_channel === 'SUBLEDGER_API'` and any line touches a control account, instructing the user to reverse or adjust the transaction inside the owning module (unless an explicit audited override is invoked).

### 3.2 Deterministic Error Contract

All rejections return `{ error: { code, message, requestId, details } }`:

| Error Code | HTTP | Meaning & Handling |
| :--- | :---: | :--- |
| `CONTROL_ACCOUNT_MANUAL_POSTING_FORBIDDEN` | `403` | Manual journal attempted on a control account without override. Includes `accountCode`, `accountName`, and `ownerModuleKey` so the UI directs the user to the owning module. |
| `CONTROL_ACCOUNT_OWNER_MISMATCH` | `403` | Tier 3 module attempted to post to a control account owned by a different module. Treated by outbox dispatchers as a **non-retryable / dead-letter** error. |
| `CONTROL_OVERRIDE_FORBIDDEN` | `403` | Caller lacks `books:control_account_override` permission, or `allow_manual_override = 0`. |
| `CONTROL_OVERRIDE_REASON_REQUIRED` | `400` | Override requested without a valid `overrideCategory` or sufficient `overrideReason`. |
| `CONTROL_ACCOUNT_REVERSAL_FORBIDDEN` | `403` | Manual reversal attempted on a subledger-originated control-account journal. |

---

## 4. Phase 3: Dual-Duty Governance & RBAC (`erp.db`)

* **Admin Duty Configuration (`Entry.ERP Administration` / `Entry.Books Module Admin`):**
  * Restrict toggling `is_control_account`, changing `owner_module_key` / `owner_module_guid`, and toggling `allow_manual_override` strictly to **Admin Duty** sessions.
  * Write every configuration change to `erp.db`'s governance audit trail with `actorId`, `erpGuid`, `accountCode`, before/after state, and `X-Request-Id`.
  * Require explicit confirmation when enabling `is_control_account` on an account with an existing non-zero balance, prompting the administrator to verify tie-out against the owning subledger.
* **Operational Duty Override Permission:**
  * Add `books:control_account_override` to `Entry.Books` operational roles:
    * `Viewer`: ❌ Denied
    * `Operator`: ❌ Denied
    * `Approver`: ✅ Allowed (audited)
    * `Owner` / Personal `Book Owner`: ✅ Allowed (audited)

---

## 5. Phase 4: Subledger Tie-Out & Reconciliation Check

Control enforcement prevents *future* drift; a standardized tie-out check proves `Entry.Books` and each Tier 3 subledger agree as of any date.

### 5.1 Standardized Tier 3 Reconciliation Endpoint (Additive Minor Bump, e.g., `1.1.0`)

Each Tier 3 module exposes:
`GET /api/v1/reconciliation/control-balances?asOf=YYYY-MM-DD` (scoped by `erpGuid` and `moduleGuid`).

Response payload:
```json
{
  "asOfDate": "2026-12-08",
  "moduleKey": "entry.lease",
  "moduleGuid": "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx",
  "balances": [
    {
      "controlAccountRole": "LEASE_LIABILITY",
      "subledgerBalance": 50000.00,
      "activeContractCount": 2,
      "pendingOutboxCount": 0,
      "pendingOutboxNetAmount": 0.00
    }
  ]
}
```

* Implement first in `Entry.Lease` (summing active Lease Liability, ROU Asset, and Novated Packaging Pool balances).

### 5.2 `computeControlAccountTieOut(erpContext, asOfDate)` in `Entry.Books`

* Queries GL balances for all accounts where `is_control_account = 1` as of `asOfDate`.
* Calls each owning module's reconciliation endpoint over versioned HTTP (propagating `X-Request-Id`).
* Computes:
  $$\text{Variance} = \text{GL Balance} - \text{Subledger Balance}$$
* Separates expected timing differences (`pendingOutboxNetAmount`) from unexplained discrepancies and surfaces any manual override journals posted during the period.

---

## 6. Phase 5: UI & Diagnostics Surface

* **Chart of Accounts (`Entry.Books`):**
  * Show a `Control Account` badge and owning module tag (e.g., `Entry.Lease`) on each controlled row.
  * In **Admin Duty**, expose edit controls for `is_control_account`, `owner_module_key`, and `allow_manual_override`.
* **Manual Journal Entry Form (`Entry.Books`):**
  * Render control accounts as disabled/locked by default in the account selector with inline guidance (`Managed by Entry.Lease`).
  * For users holding `books:control_account_override`, display an **"Enable Control Account Override"** toggle that reveals `Override Category` and `Reason` inputs and unlocks control accounts for that entry.
  * Surface server rejections via the standard alert banner with `requestId` and **Copy Error Details**.
* **Control Account Tie-Out Report (`Entry.Books` $\rightarrow$ Reports):**
  * Displays `Account | Owning Module | GL Balance | Subledger Balance | Pending Outbox | Variance | Status (In Balance / Out of Balance)` with drill-down to any manual override journals affecting that account.

---

## 7. Phase 6: Automated Tests & Documentation

### 7.1 Automated Test Suite Additions
1. **Migration & Backup:** Verify forward-only migration, `PRAGMA user_version` bump, SHA-256 checksum, pre-migration backup file creation, and forward-compatibility guard.
2. **Manual Posting Guard:** Verify `MANUAL_UI` posts to a control account fail with `403 CONTROL_ACCOUNT_MANUAL_POSTING_FORBIDDEN` and leave `books.db` unchanged.
3. **Subledger Ownership:** Verify `Entry.Lease` outbox dispatch posts cleanly to `entry.lease` control accounts, while a mismatched module fails with `403 CONTROL_ACCOUNT_OWNER_MISMATCH`.
4. **Reversal Guard:** Verify manual reversal of a `SUBLEDGER_API` control-account journal fails with `403 CONTROL_ACCOUNT_REVERSAL_FORBIDDEN`, while a compensating event from `Entry.Lease` succeeds.
5. **Override & Dual-Duty Governance:** Verify `Operator` is blocked from overrides, `Approver`/`Owner` can override only with valid category + reason, override fields are persisted immutably, and only **Admin Duty** can toggle `is_control_account`.
6. **Subledger Tie-Out:** Verify `Entry.Books` vs. `Entry.Lease` reports `$0.00` variance after normal outbox postings and accurately flags the exact variance after an audited manual override.

### 7.2 Documentation Updates
* Add **ADR 0006: Control Account Enforcement & Subledger Tie-Out** to `docs/adr/`.
* Update `ARCHITECTURE.md`, `SECURITY.md`, and `Entry.Books` / `Entry.Lease` API manifests.
* Add a **"Control Accounts & Subledger Reconciliation"** section to the offline User Manual, plus a brief callout in both the Mazo business tutorial and Personal Finances tutorial explaining why Lease Liability and Novated Pool accounts are protected from casual manual edits.