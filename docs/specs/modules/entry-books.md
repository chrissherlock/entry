# Module Specification: `Entry.Books` (`entry.books`)

> **Document Level:** Level 4 (Canonical Module Specification)
> **Canonical Module Key:** `entry.books` (`books`)
> **Category:** Mandatory Financial Core (Tier 3 Financial System of Record)
> **Governing ADRs:** [ADR-0001](../../adr/0001-financial-system-of-record-architecture.md), [ADR-0005](../../adr/0005-erp-guid-per-erp-identity-db-and-three-tier-sod.md), [ADR-0006](../../adr/0006-control-account-enforcement-and-subledger-tie-out.md), [ADR-0009](../../adr/0009-entity-book-type-vs-ui-profile.md), [ADR-0010](../../adr/0010-transactional-outbox-and-event-delivery-lifecycle.md), [ADR-0012](../../adr/0012-per-module-rbac-and-cross-module-sod-conflict-matrix.md)

---

## 1. Domain Ownership & Boundaries
- **Owns:** General Ledger double-entry journal engine, Chart of Accounts (CoA), Control Account enforcement & subledger tie-out, Fiscal Periods & Year-End Close, Configurable Posting Rules Engine (`Event Intent → Journal`), Canonical Accounting Commands, Authoritative Ledger-Events Inbox, Tax codes & BAS/GST reporting, 4-Eyes Journal Approvals, Attachments & OCR receipts, and core Financial Statements (Trial Balance, P&L, Balance Sheet, Cash Flow, Account Ledger).
- **Does Not Own:** Operational subledger workflows (lease schedules, daily loan interest audits, payroll gross-to-net, inventory FIFO batches, bank statement feeds, supplier 3-way match, investment tax lots). Satellite modules own those operational records and post financial consequences to `Entry.Books` over `/api/v1/ledger-events`.

---

## 2. Storage & Database Schema
- **Database:** `data/systems/<slug>.db` (`books.db`, schema v3, forward-only migrations with pre-migration backups)
- **Companion Identity/Governance DB:** `data/erps/<erp_guid>/erp.db` (`erp_settings`, `user_erp_grants`, `user_module_grants`, `sod_conflict_waivers`, `user_ui_preferences`, `erp_audit_logs`)
- **Core Tables:** `ledgers`, `accounts` (with `is_control_account`, `owner_module_key`, `owner_module_guid`, `allow_manual_override`), `journal_entries` (with `source_channel`, `source_module_key`, `override_category`, `override_reason`, `override_authorized_by`), `journal_lines`, `posting_rules`, `ledger_events_inbox`, `ledger_events_rejections`, `fiscal_periods`, `tax_codes`, `contacts`, `bills`, `invoices`, `attachments`, `users`, `roles`, `api_tokens`, `audit_logs`, `event_outbox`.

---

## 3. REST API Surface (`/api/v1/*`)
Full OpenAPI 3.1 contract: [docs/openapi/v1.json](../../openapi/v1.json) and [docs/api/books-v1.md](../../api/books-v1.md).
- **Ledger & CoA:** `GET/POST /api/v1/accounts`, `PATCH/DELETE /api/v1/accounts/:id`, `GET/POST /api/v1/journal-entries`, `POST /api/v1/journal-entries/:id/void`, `POST /api/v1/journal-entries/:id/approve`.
- **Financial Authority Ingestion:** `POST /api/v1/accounting/commands`, `POST /api/v1/ledger-events` (enforces `Idempotency-Key`, `X-Module-Guid`, producer namespace trust, and control-account ownership).
- **Posting Rules Engine:** `GET/POST /api/v1/posting-rules`, `PATCH/DELETE /api/v1/posting-rules/:id`, `POST /api/v1/posting-rules/preview`, `POST /api/v1/posting-rules/seed-defaults`.
- **Reports & Tie-Out:** `GET /api/v1/reports/trial-balance`, `GET /api/v1/reports/income-statement`, `GET /api/v1/reports/balance-sheet`, `GET /api/v1/reports/control-account-tie-out`.
- **ERP Governance & UI Lens:** `GET/PATCH /api/v1/erp/settings`, `PUT /api/v1/erp/settings/ui-default`, `GET/PUT /api/v1/erp/ui-preferences`, `POST /api/v1/erp/entity-conversion/{preview,apply}`, `GET /api/v1/erp/rbac/catalog`, `GET/PATCH /api/v1/erp/users/:id/grants`, `POST /api/v1/erp/users/:id/grants/preview-sod`.
- **Discovery & Onboarding:** `GET /api/v1/core/onboarding/status`, `POST/GET /api/v1/core/onboarding/sessions`, `POST /api/v1/core/onboarding/sessions/:bookId/{items,staging,cutover,module-calibrate}`.

---

## 4. Control Accounts, RBAC & SoD (`ADR-0006`, `ADR-0012`)
- **Specialist Domain Roles (`books`):** `journal_preparer`, `journal_approver`, `control_overrider`.
- **Control Account Protection:** Manual UI postings (`MANUAL_UI`) and direct voids touching any module-owned control account are rejected (`403 CONTROL_ACCOUNT_MANUAL_POSTING_FORBIDDEN` / `CONTROL_ACCOUNT_REVERSAL_FORBIDDEN`) unless an authorized actor (`books:control_account_override`) supplies a valid `overrideCategory` and `overrideReason` (≥ 10 chars).
- **Cross-Module SoD Rules:** `SOD-HIGH-03` (Subledger Operator + Books Control Override), `SOD-HIGH-06` (Tax Filer + Books Control Override), `SOD-CRIT-01`/`02`.

---

## 5. UI Surface & Companion Specs
- **Routes:** `/` (Entry.Books SPA), `/erp` (Entry.ERP Portal), `/erp/settings` (Entry.ERP Administration), `/onboarding` (Discovery & Baseline Calibration Wizard), `/systems` (Catalog Admin), `/tutorials`, `/manual/`.
- **Deep-Dive Specs:** [canonical-accounting-commands.md](../canonical-accounting-commands.md), [accounting-reporting-spec.md](../accounting-reporting-spec.md), [commands-vs-trusted-events-boundary.md](../commands-vs-trusted-events-boundary.md), [system-ui-and-entity-conversion.md](../system-ui-and-entity-conversion.md), [discovery-onboarding-wizard-ui.md](../discovery-onboarding-wizard-ui.md).
