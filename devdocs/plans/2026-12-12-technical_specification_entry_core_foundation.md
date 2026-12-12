# Technical Specification: `entry.core` Platform & Cross-Cutting Foundation

**Module:** `entry.core` (Wave 1 — Foundation Layer)  
**Consumers:** `erp.books`, `entry.treasury`, `entry.loan`, `entry.lease`, `entry.payables`, `entry.receivables`, `entry.assets`, `entry.tax`, and downstream modules  
**Document Type:** Engineering & Domain Technical Specification

---

## 1. Purpose & Anti-Grab-Bag Design Boundaries

`entry.core` provides the shared platform primitives, governance rules, counterparty directory, evidence/FX reference data, baseline calibration metadata, and append-only audit log used across **Entry.ERP**.

To prevent `entry.core` from becoming an unorganized "grab-bag" of unrelated domain logic:

1. **No Subledger Business State:** `entry.core` never stores loan schedules, bank statement lines, invoice line items, inventory lots, or double-entry journal lines. Those belong to their respective owning modules (`entry.loan`, `entry.treasury`, `entry.payables`, `erp.books`, etc.).
2. **No Accounting Rule Execution:** `entry.core` does not decide debit/credit posting rules, compute interest accruals, or lock fiscal periods—`erp.books` and the operational subledgers own domain calculations and ledger state transitions.
3. **Strict Cohesion by Cross-Cutting Concern:** Every table and contract in `entry.core` belongs to one of **five bounded domains**:
   * **Domain A — Book Tenancy & Governance Context** (`books`, `book_memberships`, `sod_policies`)
   * **Domain B — Request, Batch & Idempotency Correlation** (shared header/payload correlation schema & idempotency registry helpers)
   * **Domain C — Universal Party Master** (`parties`, `party_roles`, `party_payment_rails`)
   * **Domain D — Evidence Vault, Dated FX Rates & Baseline Confidence** (`evidence_documents`, `fx_rates`, `baseline_items`)
   * **Domain E — Immutable Audit Trail** (`audit_log_entries`)

---

## 2. Core Invariants & Precision Rules

1. **Exact Integer Money & Scaled Rates:**
   * All monetary values in `entry.core` (such as baseline/opening figures) are stored in **integer cents** (`*_cents`, `BIGINT`, where $1\text{ currency unit} = 100\text{ cents}$).
   * Exchange rates and rate scales use exact scaled integer representations (`rate_scaled_int` and `rate_scale`, e.g., scale $10^6$ or basis points `*_bps`)—never floating-point types (`FLOAT`, `DOUBLE`, `REAL`).
2. **Tenant & Mode Isolation:**
   * Every record in `entry.core` (except global reference definitions if any) is scoped by `book_id` (`VARCHAR(36)`).
   * Governance behavior adapts to `profile_mode`: `MULTI_USER_SOD`, `SOLE_TRADER`, or `PERSONAL_BOOK`.
3. **Append-Only Audit & Evidence Integrity:**
   * Audit log entries are append-only (`INSERT` only; no `UPDATE` or `DELETE`).
   * Evidence documents store content hashes (`sha256_hex`) and storage URIs so downstream audit packs and dispute reports can cite verifiable source proof.

---

## 3. Relational Data Model (`entry.core`)

### 3.1 Domain A: Book Tenancy & Governance Context

#### `books`
```sql
CREATE TABLE books (
    book_id             VARCHAR(36) PRIMARY KEY,
    name                VARCHAR(160) NOT NULL,
    base_currency       CHAR(3)      NOT NULL, -- ISO-4217 code, e.g., 'AUD', 'USD'
    profile_mode        VARCHAR(24)  NOT NULL, -- MULTI_USER_SOD, SOLE_TRADER, PERSONAL_BOOK
    fiscal_year_start_md CHAR(5)     NOT NULL DEFAULT '07-01', -- MM-DD
    status              VARCHAR(20)  NOT NULL DEFAULT 'ACTIVE', -- ACTIVE, ARCHIVED
    created_at          TIMESTAMP    NOT NULL,
    updated_at          TIMESTAMP    NOT NULL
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
    policy_id             VARCHAR(36) PRIMARY KEY,
    book_id               VARCHAR(36) NOT NULL REFERENCES books(book_id),
    action_scope          VARCHAR(48) NOT NULL, -- e.g., AP_BILL_APPROVE, TREASURY_RELEASE, LOAN_ADJUSTMENT, PERIOD_LOCK
    enforce_maker_checker BOOLEAN     NOT NULL DEFAULT TRUE,
    allow_self_attested   BOOLEAN     NOT NULL DEFAULT FALSE,
    min_approvers         SMALLINT    NOT NULL DEFAULT 1,
    amount_threshold_cents BIGINT     NULL,     -- Optional threshold above which stricter rules apply
    updated_at            TIMESTAMP   NOT NULL,
    UNIQUE (book_id, action_scope)
);
```

### 3.2 Domain B: Request, Batch & Idempotency Correlation

`entry.core` standardizes the correlation and idempotency contract passed across HTTP headers, outbox payloads, and audit logs:

* `request_id` (`X-Request-Id`): Unique trace identifier for a single incoming API or worker execution.
* `correlation_id`: Business workflow/process identifier tying related steps together (e.g., an audit run, a batch settlement, or a dispute cycle).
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

### 3.3 Domain C: Universal Party Master

#### `parties`
```sql
CREATE TABLE parties (
    party_id              VARCHAR(36)  PRIMARY KEY,
    book_id               VARCHAR(36)  NOT NULL REFERENCES books(book_id),
    party_type            VARCHAR(20)  NOT NULL, -- ORGANIZATION, INDIVIDUAL, BANK_OR_LENDER, GOVERNMENT_AGENCY
    legal_name            VARCHAR(200) NOT NULL,
    display_name          VARCHAR(160) NOT NULL,
    tax_identifier_type   VARCHAR(24)  NULL,     -- e.g., 'ABN', 'ACN', 'EIN', 'VAT_ID', 'TFN_MASKED'
    tax_identifier_value  VARCHAR(64)  NULL,
    country_code          CHAR(2)      NULL,
    contact_email         VARCHAR(255) NULL,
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
    role_type             VARCHAR(24) NOT NULL, -- CUSTOMER, SUPPLIER, LENDER, BORROWER, LESSOR, EMPLOYEE, TAX_AUTHORITY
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
    rail_type             VARCHAR(24)  NOT NULL, -- AU_BSB_ACCT, IBAN, SWIFT, ACH_ROUTING, PAYID, CARD_TOKEN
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

### 3.4 Domain D: Evidence Vault, Dated FX Rates & Baseline Confidence

#### `evidence_documents`
```sql
CREATE TABLE evidence_documents (
    evidence_doc_id       VARCHAR(36)  PRIMARY KEY,
    book_id               VARCHAR(36)  NOT NULL REFERENCES books(book_id),
    party_id              VARCHAR(36)  NULL REFERENCES parties(party_id),
    doc_category          VARCHAR(32)  NOT NULL, -- BANK_STATEMENT, RATE_NOTICE, LOAN_CONTRACT, LEASE_AGREEMENT, INVOICE, RECEIPT, DISPUTE_PACK
    title                 VARCHAR(200) NOT NULL,
    storage_uri           TEXT         NOT NULL,
    mime_type             VARCHAR(80)  NOT NULL,
    file_size_bytes       BIGINT       NOT NULL,
    sha256_hex            CHAR(64)     NOT NULL,
    document_date         DATE         NULL,
    uploaded_by_actor_id  VARCHAR(64)  NOT NULL,
    request_id            VARCHAR(64)  NULL,
    created_at            TIMESTAMP    NOT NULL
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
Captures opening/baseline calibration entries during onboarding (`VERIFIED`, `ESTIMATED`, `NEEDS_RESEARCH`) before or alongside subledger/ledger initialization.

```sql
CREATE TABLE baseline_items (
    baseline_item_id      VARCHAR(36)  PRIMARY KEY,
    book_id               VARCHAR(36)  NOT NULL REFERENCES books(book_id),
    target_module         VARCHAR(32)  NOT NULL, -- e.g., 'erp.books', 'entry.treasury', 'entry.loan', 'entry.assets'
    target_entity_type    VARCHAR(32)  NOT NULL,
    target_entity_ref     VARCHAR(64)  NULL,
    baseline_date         DATE         NOT NULL,
    amount_cents          BIGINT       NOT NULL,
    currency_code         CHAR(3)      NOT NULL,
    confidence_status     VARCHAR(20)  NOT NULL, -- VERIFIED, ESTIMATED, NEEDS_RESEARCH
    research_notes        TEXT         NULL,
    evidence_doc_id       VARCHAR(36)  NULL REFERENCES evidence_documents(evidence_doc_id),
    resolved_at           TIMESTAMP    NULL,
    created_at            TIMESTAMP    NOT NULL,
    updated_at            TIMESTAMP    NOT NULL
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
    action_type           VARCHAR(48)  NOT NULL, -- CREATE, UPDATE, APPROVE, REJECT, LOCK, REVERSE, DISPATCH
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

## 4. Core Governance, Conversion & Audit Rules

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
   $$\text{converted\_cents} = \left\lfloor \frac{\text{amount\_cents} \times \text{rate\_scaled\_int} + \frac{\text{rate\_scale}}{2}}{\text{rate\_scale}} \right\rfloor$$

### 4.3 Baseline Calibration Lifecycle (`VERIFIED` / `ESTIMATED` / `NEEDS_RESEARCH`)
1. Allows onboarding to start immediately using `ESTIMATED` or `NEEDS_RESEARCH` items without blocking baseline setup.
2. Any item with `confidence_status = 'NEEDS_RESEARCH'` remains visible in the baseline follow-up queue until updated with supporting proof (`evidence_doc_id`) and transitioned to `VERIFIED` (recording `resolved_at` and writing an `audit_log_entries` record).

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
  "display_name": "Example Bank",
  "tax_identifier_type": "ABN",
  "tax_identifier_value": "12345678901",
  "country_code": "AU",
  "contact_email": "disputes@example-bank.example",
  "roles": ["LENDER"]
}
```

### 5.3 Register Evidence Document
`POST /api/v1/core/evidence` *(requires `Idempotency-Key` header)*
```json
{
  "book_id": "book_01",
  "party_id": "pty_bank_01",
  "doc_category": "BANK_STATEMENT",
  "title": "Loan & Offset Statement Feb 2027",
  "storage_uri": "s3://entry-evidence/book_01/2027/03/stmt_feb_2027.pdf",
  "mime_type": "application/pdf",
  "file_size_bytes": 482910,
  "sha256_hex": "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08",
  "document_date": "2027-03-01"
}
```

### 5.4 Convert Currency Amount (`POST /api/v1/core/fx/convert`)
Query/body parameters: `book_id`, `amount_cents`, `from_currency`, `to_currency`, `conversion_date`; returns deterministic integer `converted_cents` and applied rate metadata.

### 5.5 Append Audit Entry (`POST /api/v1/core/audit-log`)
Appends an immutable entry to `audit_log_entries` carrying `book_id`, `actor_id`, `profile_mode`, `self_attested`, `module_key`, `action_type`, `entity_type`, `entity_id`, `request_id`, `correlation_id`, `batch_id`, `idempotency_key`, and before/after JSON snapshots.

---

## 6. Verification & Acceptance Test Matrix

1. **Test 1 — Profile Mode & SoD Enforcement:** Verify `MULTI_USER_SOD` rejects `maker_actor_id == actor_id` when `enforce_maker_checker = true`, `SOLE_TRADER` sets `self_attested = true` on self-approved actions, and `PERSONAL_BOOK` allows single-user actions cleanly.
2. **Test 2 — Universal Party Multi-Role Reuse:** Create one `party_id` with both `SUPPLIER` and `CUSTOMER` roles (plus a verified payment rail) and verify referencing modules share the single canonical record without duplication.
3. **Test 3 — Idempotency Replay & Conflict Guard:** Replay `POST /api/v1/core/parties` with the same `Idempotency-Key` and identical payload; verify the original `party_id` is returned without creating a duplicate row.
4. **Test 4 — Evidence Vault Provenance:** Register a document with `sha256_hex` and `evidence_doc_id`; verify downstream modules (such as `entry.loan` audit packs and `baseline_items`) can link directly to it.
5. **Test 5 — Integer FX Conversion:** Convert `10000` cents (`$100.00`) using `rate_scaled_int = 1523400` (`rate_scale = 1000000`) and verify exact integer-cent output without floating-point drift.
6. **Test 6 — Baseline Confidence Follow-Up:** Create a baseline item with `NEEDS_RESEARCH`, verify it appears in open research items, then update it with `evidence_doc_id` to `VERIFIED` and verify an immutable entry is appended to `audit_log_entries`.