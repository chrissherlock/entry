# Technical Specification: `entry.core` Platform & Cross-Cutting Foundation

<!-- lifecycle-metadata -->
> **Status:** `Superseded`
> **Owner:** entry.core
> **Updated:** 2026-12-14
> **Roadmap Stage:** Layer 0 (Core Foundation — Completed)
> **Linked Issues:** #69
> **Superseded By:** [plans/completed/2026-12-12-technical_specification_entry_core_foundation.md](plans/completed/2026-12-12-technical_specification_entry_core_foundation.md)

**Module:** `entry.core` (Wave 1 — Foundation Layer)

**Consumers:** `erp.books`, `entry.treasury`, `entry.loan`, `entry.lease`, `entry.payables`, `entry.receivables`, `entry.assets`, `entry.tax`, and downstream modules

**Document Type:** Engineering & Domain Technical Specification

---

## 1. Purpose & Anti-Grab-Bag Design Boundaries

`entry.core` provides the shared platform primitives, governance rules, counterparty directory (including portal/contact access hints), evidence/FX reference data (including physical and external storage pointers), baseline calibration & discovery provenance metadata, and append-only audit log used across **Entry.ERP**.

To prevent `entry.core` from becoming an unorganized "grab-bag" of unrelated domain logic:

1. **No Subledger Business State:** `entry.core` never stores loan schedules, bank statement lines, invoice line items, inventory lots, or double-entry journal lines. Those belong to their respective owning modules (`entry.loan`, `entry.treasury`, `entry.payables`, `erp.books`, etc.).

2. **No Accounting Rule Execution:** `entry.core` does not decide debit/credit posting rules, compute interest accruals, or lock fiscal periods—`erp.books` and the operational subledgers own domain calculations and ledger state transitions.

3. **No Plaintext Secret Storage:** `entry.core` stores portal URLs, login usernames/customer numbers, MFA method hints, and password-manager references, **never** raw passwords, PINs, or 2FA cryptographic seeds.

4. **Strict Cohesion by Cross-Cutting Concern:** Every table and contract in `entry.core` belongs to one of **five bounded domains**:

   * **Domain A — Book Tenancy & Governance Context** (`books`, `book_memberships`, `sod_policies`)

   * **Domain B — Request, Batch & Idempotency Correlation** (shared header/payload correlation schema & idempotency registry helpers)

   * **Domain C — Universal Party Master & Access Channels** (`parties`, `party_roles`, `party_payment_rails`, `party_access_channels`)

   * **Domain D — Evidence Vault, Dated FX Rates & Discovery Baseline Provenance** (`evidence_documents`, `fx_rates`, `baseline_items`, `baseline_research_logs`)

   * **Domain E — Immutable Audit Trail** (`audit_log_entries`)

---

## 2. Core Invariants & Precision Rules

1. **Exact Integer Money & Scaled Rates:**

   * All monetary values in `entry.core` (such as baseline/opening figures) are stored in **integer cents** (`*_cents`, `BIGINT`, where $1\text{ currency unit} = 100\text{ cents}$).

   * Exchange rates and rate scales use exact scaled integer representations (`rate_scaled_int` and `rate_scale`, e.g., scale $10^6$ or basis points `*_bps`)—never floating-point types (`FLOAT`, `DOUBLE`, `REAL`).

2. **Tenant & Mode Isolation:**

   * Every record in `entry.core` is scoped by `book_id` (`VARCHAR(36)`).

   * Governance behavior adapts to `profile_mode`: `MULTI_USER_SOD`, `SOLE_TRADER`, or `PERSONAL_BOOK`.

3. **Append-Only Audit & Evidence Storage Integrity:**

   * Audit log entries are append-only (`INSERT` only; no `UPDATE` or `DELETE`).

   * Evidence documents support both uploaded digital files (with `sha256_hex`) and external/physical storage pointers (`storage_backend`, `storage_location`) so multi-month discovery and ongoing operations can locate bills, contracts, and notices before or after scanning.

4. **Credential-Safe Access Pointers:**

   * `party_access_channels` validates that secret-like fields are never persisted; login hints reference external credential managers (`vault_provider`, `vault_item_hint`) alongside public portal URLs, phone numbers, and account references.

---

## 3. Relational Data Model (`entry.core`)

### 3.1 Domain A: Book Tenancy & Governance Context

#### `books`

```sql
CREATE TABLE books (
    book_id              VARCHAR(36) PRIMARY KEY,
    name                 VARCHAR(160) NOT NULL,
    base_currency        CHAR(3)      NOT NULL, -- ISO-4217 code, e.g., 'AUD', 'USD'
    profile_mode         VARCHAR(24)  NOT NULL, -- MULTI_USER_SOD, SOLE_TRADER, PERSONAL_BOOK
    onboarding_state     VARCHAR(24)  NOT NULL DEFAULT 'DISCOVERY', -- DISCOVERY, CALIBRATING, READY_FOR_CUTOVER, LIVE
    fiscal_year_start_md CHAR(5)      NOT NULL DEFAULT '07-01', -- MM-DD
    status               VARCHAR(20)  NOT NULL DEFAULT 'ACTIVE', -- ACTIVE, ARCHIVED
    created_at           TIMESTAMP    NOT NULL,
    updated_at           TIMESTAMP    NOT NULL
);
```

#### `book_memberships`

```sql
CREATE TABLE book_memberships (
    membership_id       VARCHAR(36) PRIMARY KEY,
    book_id             VARCHAR(36) NOT NULL REFERENCES books(book_id),
    actor_id            VARCHAR(64) NOT NULL,
    role_key            VARCHAR(32) NOT NULL, -- OWNER, ADMIN, PREPARER, APPROVER, TREASURER, AUDITOR, VIEWER
    can_prepare         BOOLEAN     NOT NULL DEFAULT FALSE,
    can_approve         BOOLEAN     NOT NULL DEFAULT FALSE,
    can_release_funds   BOOLEAN     NOT NULL DEFAULT FALSE,
    is_active           BOOLEAN     NOT NULL DEFAULT TRUE,
    created_at          TIMESTAMP   NOT NULL,
    UNIQUE (book_id, actor_id, role_key)
);
```

#### `sod_policies`

```sql
CREATE TABLE sod_policies (
    policy_id              VARCHAR(36) PRIMARY KEY,
    book_id                VARCHAR(36) NOT NULL REFERENCES books(book_id),
    action_scope           VARCHAR(48) NOT NULL, -- e.g., AP_BILL_APPROVE, TREASURY_RELEASE, LOAN_ADJUSTMENT, PERIOD_LOCK
    enforce_maker_checker  BOOLEAN     NOT NULL DEFAULT TRUE,
    allow_self_attested    BOOLEAN     NOT NULL DEFAULT FALSE,
    min_approvers          SMALLINT    NOT NULL DEFAULT 1,
    amount_threshold_cents BIGINT      NULL,     -- Optional threshold above which stricter rules apply
    updated_at             TIMESTAMP   NOT NULL,
    UNIQUE (book_id, action_scope)
);
```

### 3.2 Domain B: Request, Batch & Idempotency Correlation

`entry.core` standardizes the correlation and idempotency contract passed across HTTP headers, outbox payloads, and audit logs:

* `request_id` (`X-Request-Id`): Unique trace identifier for a single incoming API or worker execution.

* `correlation_id`: Business workflow/process identifier tying related steps together (e.g., an audit run, a batch settlement, a discovery research cycle, or a dispute pack).

* `batch_id`: Optional grouping key when a single business action produces multiple sequenced or grouped outbox events.

* `idempotency_key` (`Idempotency-Key`): Deterministic caller-supplied key preventing duplicate side effects on retry.

#### `idempotency_records`

```sql
CREATE TABLE idempotency_records (
    idempotency_record_id VARCHAR(36)  PRIMARY KEY,
    book_id               VARCHAR(36)  NOT NULL REFERENCES books(book_id),
    scope_key             VARCHAR(64)  NOT NULL, -- e.g., 'core.party', 'core.evidence', 'loan.notification'
    idempotency_key       VARCHAR(128) NOT NULL,
    request_hash          CHAR(64)     NOT NULL, -- SHA-256 of canonical request payload
    resource_type         VARCHAR(48)  NOT NULL,
    resource_id           VARCHAR(64)  NOT NULL,
    response_status_code  SMALLINT     NOT NULL,
    response_body_json    TEXT         NOT NULL,
    created_at            TIMESTAMP    NOT NULL,
    expires_at            TIMESTAMP    NULL,
    UNIQUE (book_id, scope_key, idempotency_key)
);
```

### 3.3 Domain C: Universal Party Master & Access Channels

#### `parties`

```sql
CREATE TABLE parties (
    party_id              VARCHAR(36)  PRIMARY KEY,
    book_id               VARCHAR(36)  NOT NULL REFERENCES books(book_id),
    party_type            VARCHAR(20)  NOT NULL, -- ORGANIZATION, INDIVIDUAL, BANK_OR_LENDER, GOVERNMENT_AGENCY
    legal_name            VARCHAR(200) NOT NULL,
    trading_name          VARCHAR(200) NULL,
    display_name          VARCHAR(160) NOT NULL,
    tax_identifier_type   VARCHAR(24)  NULL,     -- e.g., 'ABN', 'ACN', 'EIN', 'VAT_ID', 'TFN_MASKED'
    tax_identifier_value  VARCHAR(64)  NULL,
    secondary_reg_type    VARCHAR(24)  NULL,     -- e.g., 'ACN' when primary is 'ABN'
    secondary_reg_value   VARCHAR(64)  NULL,
    country_code          CHAR(2)      NULL,
    registered_address    TEXT         NULL,
    contact_email         VARCHAR(255) NULL,
    primary_phone         VARCHAR(48)  NULL,
    status                VARCHAR(20)  NOT NULL DEFAULT 'ACTIVE', -- ACTIVE, INACTIVE, ARCHIVED
    created_at            TIMESTAMP    NOT NULL,
    updated_at            TIMESTAMP    NOT NULL
);
```

#### `party_roles`

```sql
CREATE TABLE party_roles (
    party_role_id         VARCHAR(36) PRIMARY KEY,
    book_id               VARCHAR(36) NOT NULL REFERENCES books(book_id),
    party_id              VARCHAR(36) NOT NULL REFERENCES parties(party_id),
    role_type             VARCHAR(24) NOT NULL, -- CUSTOMER, SUPPLIER, LENDER, BORROWER, LESSOR, INSURER, EMPLOYEE, TAX_AUTHORITY
    is_primary            BOOLEAN     NOT NULL DEFAULT FALSE,
    external_ref_code     VARCHAR(64) NULL,
    created_at            TIMESTAMP   NOT NULL,
    UNIQUE (book_id, party_id, role_type)
);
```

#### `party_payment_rails`

```sql
CREATE TABLE party_payment_rails (
    payment_rail_id       VARCHAR(36)  PRIMARY KEY,
    book_id               VARCHAR(36)  NOT NULL REFERENCES books(book_id),
    party_id              VARCHAR(36)  NOT NULL REFERENCES parties(party_id),
    rail_type             VARCHAR(24)  NOT NULL, -- AU_BSB_ACCT, IBAN, SWIFT, ACH_ROUTING, PAYID, BPAY, CARD_TOKEN
    account_holder_name   VARCHAR(160) NOT NULL,
    routing_or_bsb_code   VARCHAR(32)  NULL,
    account_number_masked VARCHAR(64)  NOT NULL,
    currency_code         CHAR(3)      NOT NULL,
    is_verified           BOOLEAN      NOT NULL DEFAULT FALSE,
    verified_at           TIMESTAMP    NULL,
    verified_by_actor_id  VARCHAR(64)  NULL,
    is_default            BOOLEAN      NOT NULL DEFAULT FALSE
);
```

#### `party_access_channels`

Stores portal URLs, support/dispute phone lines, customer/policy/loan references, MFA hints, and password-manager pointers (without raw passwords) for both multi-month discovery and ongoing post-cutover retrieval.

```sql
CREATE TABLE party_access_channels (
    access_channel_id     VARCHAR(36)  PRIMARY KEY,
    book_id               VARCHAR(36)  NOT NULL REFERENCES books(book_id),
    party_id              VARCHAR(36)  NOT NULL REFERENCES parties(party_id),
    channel_label         VARCHAR(120) NOT NULL, -- e.g., 'Home Loan Online Portal', 'Disputes Phone Line', 'Tax Agent Portal'
    channel_type          VARCHAR(24)  NOT NULL, -- WEB_PORTAL, PHONE_SUPPORT, EMAIL_DESK, MOBILE_APP, POSTAL
    portal_url            TEXT         NULL,
    phone_number          VARCHAR(48)  NULL,
    support_hours_note    VARCHAR(120) NULL,
    account_or_ref_number VARCHAR(96)  NULL,     -- Customer ID, policy #, loan ref, BPAY CRN
    login_identifier_hint VARCHAR(120) NULL,     -- e.g., 'Client ID 884120 or primary email'
    mfa_method_hint       VARCHAR(120) NULL,     -- e.g., 'Authenticator app on primary phone'
    vault_provider        VARCHAR(48)  NULL,     -- e.g., '1PASSWORD', 'APPLE_PASSWORDS', 'BITWARDEN', 'PHYSICAL_SAFE'
    vault_item_hint       VARCHAR(160) NULL,     -- Item title/path in credential manager (NEVER raw password)
    retrieval_notes       TEXT         NULL,     -- e.g., 'Statements -> Annual Tax Summary -> Export CSV'
    last_verified_at      TIMESTAMP    NULL,
    created_at            TIMESTAMP    NOT NULL,
    updated_at            TIMESTAMP    NOT NULL
);
```

### 3.4 Domain D: Evidence Vault, Dated FX Rates & Discovery Baseline Provenance

#### `evidence_documents`

Tracks both uploaded digital artifacts and external/physical storage locations so users know exactly where bills, contracts, and notices are stored.

```sql
CREATE TABLE evidence_documents (
    evidence_doc_id       VARCHAR(36)  PRIMARY KEY,
    book_id               VARCHAR(36)  NOT NULL REFERENCES books(book_id),
    party_id              VARCHAR(36)  NULL REFERENCES parties(party_id),
    access_channel_id     VARCHAR(36)  NULL REFERENCES party_access_channels(access_channel_id),
    doc_category          VARCHAR(32)  NOT NULL, -- BANK_STATEMENT, RATE_NOTICE, LOAN_CONTRACT, LEASE_AGREEMENT, SETTLEMENT_STATEMENT, INVOICE, RECEIPT, TAX_RETURN, INSURANCE_POLICY, DISPUTE_PACK
    title                 VARCHAR(200) NOT NULL,
    storage_backend       VARCHAR(24)  NOT NULL, -- LOCAL_VAULT, S3_OBJECT, CLOUD_DRIVE, SHAREPOINT, EMAIL_ARCHIVE, PHYSICAL_FOLDER, EXTERNAL_PORTAL
    storage_location      TEXT         NOT NULL, -- S3 URI, local path, cloud folder path, or physical filing cabinet/folder label
    is_digitized_copy     BOOLEAN      NOT NULL DEFAULT TRUE, -- FALSE when pointer-only (e.g., physical folder not yet scanned)
    mime_type             VARCHAR(80)  NULL,
    file_size_bytes       BIGINT       NULL,
    sha256_hex            CHAR(64)     NULL,     -- Required when is_digitized_copy = TRUE
    document_date         DATE         NULL,
    retention_until_date  DATE         NULL,     -- Statutory record-keeping retention date
    uploaded_by_actor_id  VARCHAR(64)  NOT NULL,
    request_id            VARCHAR(64)  NULL,
    created_at            TIMESTAMP    NOT NULL,
    updated_at            TIMESTAMP    NOT NULL,
    CHECK (is_digitized_copy = FALSE OR sha256_hex IS NOT NULL)
);
```

#### `fx_rates`

```sql
CREATE TABLE fx_rates (
    fx_rate_id            VARCHAR(36) PRIMARY KEY,
    book_id               VARCHAR(36) NOT NULL REFERENCES books(book_id),
    from_currency         CHAR(3)     NOT NULL,
    to_currency           CHAR(3)     NOT NULL,
    rate_date             DATE        NOT NULL,
    rate_scaled_int       BIGINT      NOT NULL, -- e.g., 1.523400 at scale 1,000,000 => 1523400
    rate_scale            INT         NOT NULL DEFAULT 1000000,
    source_label          VARCHAR(64) NOT NULL, -- e.g., 'RBA_DAILY', 'ECB', 'MANUAL_OVERRIDE'
    evidence_doc_id       VARCHAR(36) NULL REFERENCES evidence_documents(evidence_doc_id),
    created_at            TIMESTAMP   NOT NULL,
    UNIQUE (book_id, from_currency, to_currency, rate_date, source_label),
    CHECK (from_currency <> to_currency),
    CHECK (rate_scaled_int > 0 AND rate_scale > 0)
);
```

#### `baseline_items`

Captures opening/baseline calibration entries during discovery (`VERIFIED`, `ESTIMATED`, `NEEDS_RESEARCH`), linking to parties, access channels, and evidence storage pointers, and persisting into the Post-Cutover Refinement Queue after `LIVE` cutover.

```sql
CREATE TABLE baseline_items (
    baseline_item_id      VARCHAR(36)  PRIMARY KEY,
    book_id               VARCHAR(36)  NOT NULL REFERENCES books(book_id),
    party_id              VARCHAR(36)  NULL REFERENCES parties(party_id),
    access_channel_id     VARCHAR(36)  NULL REFERENCES party_access_channels(access_channel_id),
    target_module         VARCHAR(32)  NOT NULL, -- e.g., 'erp.books', 'entry.treasury', 'entry.loan', 'entry.assets', 'entry.payables'
    target_entity_type    VARCHAR(32)  NOT NULL,
    target_entity_ref     VARCHAR(64)  NULL,
    impact_tier           VARCHAR(24)  NOT NULL DEFAULT 'MATERIAL_RECURRING', -- BLOCKING_ANCHOR, MATERIAL_RECURRING, MINOR_OPTIONAL
    baseline_date         DATE         NOT NULL,
    amount_cents          BIGINT       NOT NULL,
    currency_code         CHAR(3)      NOT NULL,
    confidence_status     VARCHAR(20)  NOT NULL, -- VERIFIED, ESTIMATED, NEEDS_RESEARCH
    where_to_get_hint     TEXT         NULL,     -- Actionable retrieval instructions for multi-month research
    blocking_reason       TEXT         NULL,     -- e.g., 'Awaiting lender historical interest breakdown requested 12/12'
    last_checked_at       TIMESTAMP    NULL,
    next_followup_at      DATE         NULL,
    evidence_doc_id       VARCHAR(36)  NULL REFERENCES evidence_documents(evidence_doc_id),
    cutover_journal_id    VARCHAR(64)  NULL,     -- Populated when committed at Starter Cutover
    resolved_at           TIMESTAMP    NULL,
    created_at            TIMESTAMP    NOT NULL,
    updated_at            TIMESTAMP    NOT NULL
);
```

#### `baseline_research_logs`

Append-only log of follow-up attempts (portal checks, phone calls, document requests) on `NEEDS_RESEARCH` or `ESTIMATED` items so multi-month discovery never repeats lost work.

```sql
CREATE TABLE baseline_research_logs (
    research_log_id       VARCHAR(36) PRIMARY KEY,
    book_id               VARCHAR(36) NOT NULL REFERENCES books(book_id),
    baseline_item_id      VARCHAR(36) NOT NULL REFERENCES baseline_items(baseline_item_id),
    access_channel_id     VARCHAR(36) NULL REFERENCES party_access_channels(access_channel_id),
    actor_id              VARCHAR(64) NOT NULL,
    checked_at            TIMESTAMP   NOT NULL,
    attempt_type          VARCHAR(24) NOT NULL, -- PORTAL_LOGIN, PHONE_CALL, EMAIL_SENT, PHYSICAL_SEARCH, STATEMENT_IMPORT
    outcome_status        VARCHAR(24) NOT NULL, -- STILL_WAITING, PARTIAL_INFO, DOCUMENT_FOUND, VERIFIED
    notes                 TEXT        NOT NULL, -- e.g., 'Called 1300-XXX-XXX, ref #99182; bank emailing 2024-2026 interest summary'
    evidence_doc_id       VARCHAR(36) NULL REFERENCES evidence_documents(evidence_doc_id)
);
```

### 3.5 Domain E: Immutable Audit Trail

#### `audit_log_entries`

```sql
CREATE TABLE audit_log_entries (
    audit_entry_id        VARCHAR(36)  PRIMARY KEY,
    book_id               VARCHAR(36)  NOT NULL REFERENCES books(book_id),
    occurred_at           TIMESTAMP    NOT NULL,
    actor_id              VARCHAR(64)  NOT NULL,
    profile_mode          VARCHAR(24)  NOT NULL,
    self_attested         BOOLEAN      NOT NULL DEFAULT FALSE,
    module_key            VARCHAR(32)  NOT NULL, -- e.g., 'entry.core', 'erp.books', 'entry.loan'
    action_type           VARCHAR(48)  NOT NULL, -- CREATE, UPDATE, APPROVE, REJECT, LOCK, REVERSE, DISPATCH, CUTOVER_PROMOTE
    entity_type           VARCHAR(48)  NOT NULL,
    entity_id             VARCHAR(64)  NOT NULL,
    request_id            VARCHAR(64)  NOT NULL,
    correlation_id        VARCHAR(64)  NULL,
    batch_id              VARCHAR(64)  NULL,
    idempotency_key       VARCHAR(128) NULL,
    before_state_json     TEXT         NULL,
    after_state_json      TEXT         NULL
);
```

---

## 4. Core Governance, Conversion & Discovery Continuity Rules

### 4.1 Governance Context & SoD Evaluation

Given `(book_id, actor_id, action_scope, maker_actor_id, request_id)`:

1. Load `books.profile_mode` and `sod_policies` for `(book_id, action_scope)` and `book_memberships` for `(book_id, actor_id)`.

2. If `profile_mode == 'PERSONAL_BOOK'`:

   * Permit action with `self_attested = FALSE` (household mode does not block single-user actions).

3. If `profile_mode == 'SOLE_TRADER'`:

   * Permit action when `can_prepare` or `can_approve` is true, setting `self_attested = TRUE` when `maker_actor_id == actor_id` so period-end tie-out checklists can surface self-attested items.

4. If `profile_mode == 'MULTI_USER_SOD'`:

   * Reject if `actor_id` lacks required role permission (`can_approve` / `can_release_funds`).

   * If `enforce_maker_checker == TRUE` and `maker_actor_id IS NOT NULL` and `maker_actor_id == actor_id`, reject with `SOD_MAKER_CHECKER_VIOLATION` (`409 Conflict` / `403 Forbidden`).

### 4.2 Deterministic Integer FX Conversion

To convert `amount_cents` (`BIGINT`) from `from_currency` to `to_currency` on `conversion_date`:

1. If `from_currency == to_currency`, return `amount_cents` unchanged.

2. Look up `fx_rates` for `(book_id, from_currency, to_currency, rate_date <= conversion_date)` ordered by `rate_date DESC` (preferring configured source priority).

3. Compute converted integer cents using half-up integer rounding:

   $$
   \text{converted\_cents} = \left\lfloor \frac{\text{amount\_cents} \times \text{rate\_scaled\_int} + \frac{\text{rate\_scale}}{2}}{\text{rate\_scale}} \right\rfloor
   $$

### 4.3 Multi-Month Discovery & Post-Cutover Continuity

1. **Credential-Safe Persistence:** When a user records a bank, insurer, utility, or supplier during Discovery, their business metadata (`ABN`/`ACN`), `party_access_channels` (portal URLs, phone numbers, account references, password-manager item hints), and `evidence_documents` (`storage_backend` + `storage_location`) are stored directly in `entry.core` so they remain available across multi-month research and throughout ongoing `LIVE` operations.

2. **Secret-Rejection Guardrail:** API validation rejects payloads containing raw secret keys (e.g., `password`, `pin`, `secret`, `totp_seed`) on `party_access_channels` with `422 Unprocessable Entity` (`PLAINTEXT_CREDENTIALS_PROHIBITED`).

3. **Post-Cutover Refinement Lifecycle:** Items with `confidence_status IN ('ESTIMATED', 'NEEDS_RESEARCH')` carry into the Post-Cutover Refinement Queue after `books.onboarding_state` transitions to `LIVE`. Resolving an item links the verified `evidence_doc_id`, updates `confidence_status = 'VERIFIED'`, records `resolved_at`, and appends an immutable `audit_log_entries` record.

---

## 5. REST & Internal Service Contracts

### 5.1 Resolve Governance & Request Context

`POST /api/v1/core/context/authorize`

```json
{
  "book_id": "book_01",
  "actor_id": "usr_alice",
  "action_scope": "LOAN_ADJUSTMENT",
  "maker_actor_id": "usr_bob",
  "amount_cents": 2408,
  "request_id": "req_98f1c2",
  "correlation_id": "corr_audit_2027_01"
}
```

### 5.2 Upsert Universal Party & Roles

`POST /api/v1/core/parties` *(requires `Idempotency-Key` header)*

```json
{
  "book_id": "book_01",
  "party_type": "BANK_OR_LENDER",
  "legal_name": "Example Home Loans Pty Ltd",
  "trading_name": "Example Bank",
  "display_name": "Example Bank",
  "tax_identifier_type": "ABN",
  "tax_identifier_value": "12345678901",
  "secondary_reg_type": "ACN",
  "secondary_reg_value": "123456789",
  "country_code": "AU",
  "contact_email": "disputes@example-bank.example",
  "primary_phone": "1300-555-019",
  "roles": ["LENDER"]
}
```

### 5.3 Register Party Access Channel (Portal, Phone & Vault Hint)

`POST /api/v1/core/parties/{party_id}/access-channels` *(requires `Idempotency-Key` header)*

```json
{
  "book_id": "book_01",
  "channel_label": "Home Loan & Offset Online Portal",
  "channel_type": "WEB_PORTAL",
  "portal_url": "https://online.example-bank.example/login",
  "phone_number": "1300-555-019",
  "support_hours_note": "Mon-Fri 8am-8pm AEST",
  "account_or_ref_number": "HL-8841209",
  "login_identifier_hint": "Customer ID 8841209",
  "mfa_method_hint": "Authenticator app on primary iPhone",
  "vault_provider": "APPLE_PASSWORDS",
  "vault_item_hint": "Example Bank - Home Loan",
  "retrieval_notes": "Accounts -> Loan 1234 -> Statements & Interest Summary -> Download PDF/CSV"
}
```

### 5.4 Register Evidence Document or Storage Location Pointer

`POST /api/v1/core/evidence` *(requires `Idempotency-Key` header)*

```json
{
  "book_id": "book_01",
  "party_id": "pty_bank_01",
  "access_channel_id": "acc_chan_01",
  "doc_category": "SETTLEMENT_STATEMENT",
  "title": "2016 Property Purchase Settlement Statement ($735,000)",
  "storage_backend": "PHYSICAL_FOLDER",
  "storage_location": "Home Office Filing Cabinet -> Drawer 2 -> Blue Property Folder",
  "is_digitized_copy": false,
  "document_date": "2016-08-19"
}
```

### 5.5 Log Discovery Research Follow-Up & Update Baseline Confidence

`POST /api/v1/core/baseline-items/{baseline_item_id}/research-logs` *(requires `Idempotency-Key` header)*

```json
{
  "book_id": "book_01",
  "access_channel_id": "acc_chan_01",
  "actor_id": "usr_alice",
  "attempt_type": "PHONE_CALL",
  "outcome_status": "STILL_WAITING",
  "notes": "Called 1300-555-019 (case #SR-44102); lender confirmed historical rate breakdown will be uploaded to portal Inbox within 10 business days.",
  "next_followup_at": "2027-01-15"
}
```

### 5.6 Convert Currency Amount (`POST /api/v1/core/fx/convert`)

Query/body parameters: `book_id`, `amount_cents`, `from_currency`, `to_currency`, `conversion_date`; returns deterministic integer `converted_cents` and applied rate metadata.

### 5.7 Append Audit Entry (`POST /api/v1/core/audit-log`)

Appends an immutable entry to `audit_log_entries` carrying `book_id`, `actor_id`, `profile_mode`, `self_attested`, `module_key`, `action_type`, `entity_type`, `entity_id`, `request_id`, `correlation_id`, `batch_id`, `idempotency_key`, and before/after JSON snapshots.

---

## 6. Verification & Acceptance Test Matrix

1. **Test 1 — Profile Mode & SoD Enforcement:** Verify `MULTI_USER_SOD` rejects `maker_actor_id == actor_id` when `enforce_maker_checker = true`, `SOLE_TRADER` sets `self_attested = true` on self-approved actions, and `PERSONAL_BOOK` allows single-user actions cleanly.

2. **Test 2 — Universal Party Multi-Role & ABN Reuse:** Create one `party_id` with `ABN`/`ACN` and both `SUPPLIER` and `CUSTOMER` roles (plus a verified payment rail) and verify referencing modules share the single canonical record without duplication.

3. **Test 3 — Access Channel & Credential-Safety Guard:** Register a `party_access_channels` record with portal URL, support phone number, and `vault_item_hint`; verify it persists across discovery and `LIVE` modes, and verify any request containing plaintext `password` or `pin` fields is rejected (`422`).

4. **Test 4 — Evidence Vault Digital & Physical Storage Pointers:** Register both a digitized PDF (`is_digitized_copy = true` with `sha256_hex`) and a physical folder pointer (`storage_backend = 'PHYSICAL_FOLDER'`, `is_digitized_copy = false`); verify downstream modules (such as `entry.loan` audit packs and `baseline_items`) can link directly to both.

5. **Test 5 — Multi-Month Discovery Provenance & Post-Cutover Refinement:** Create a `NEEDS_RESEARCH` baseline item, append two `baseline_research_logs` entries across simulated weeks, transition `books.onboarding_state` to `LIVE`, and verify the item, its access channels, and its storage pointers remain intact until resolved to `VERIFIED` with an immutable audit entry.

6. **Test 6 — Integer FX Conversion & Idempotency Replay:** Convert `10000` cents (`$100.00`) using `rate_scaled_int = 1523400` (`rate_scale = 1000000`) with exact integer-cent output, and replay `POST /api/v1/core/parties` with the same `Idempotency-Key` to verify deduplication.