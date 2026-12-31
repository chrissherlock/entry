/**
 * `entry.core` Platform & Cross-Cutting Foundation — SQLite Schema & Migrations
 * (`src/models/core/db.js`, Layer 0 / Wave 1).
 *
 * Strictly bounded to five cross-cutting domains (no subledger business state,
 * no accounting rule execution):
 *   Domain A: Book Tenancy & Governance Context (`books`, `book_memberships`, `sod_policies`)
 *   Domain B: Request, Batch & Idempotency Correlation (`idempotency_records`)
 *   Domain C: Universal Party Master (`parties`, `party_roles`, `party_payment_rails`)
 *   Domain D: Evidence Vault, Dated FX Rates & Baseline Confidence (`evidence_documents`, `fx_rates`, `baseline_items`)
 *   Domain E: Immutable Append-Only Audit Trail (`audit_log_entries`)
 */

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { runMigrations } from '../shared/migrations.js';
import { APP_VERSION } from '../shared/compatibility.js';


export class CoreError extends Error {
  constructor(message, status = 400, code = 'CORE_ERROR', details = null) {
    super(message);
    this.name = 'CoreError';
    this.status = status;
    this.code = code;
    if (details) this.details = details;
  }
}


const CORE_TENANT_GUID_CHECK = `length(%1$s) = 36
  AND %1$s = lower(%1$s)
  AND %1$s GLOB '????????-????-4???-[89ab]???-????????????'
  AND %1$s NOT GLOB '*[^0-9a-f-]*'`;

function migrateTypedCoreMembershipSchema(db) {
  const tenantGuidCheck = (column) => CORE_TENANT_GUID_CHECK.replaceAll('%1$s', column);
  db.exec(`
    ALTER TABLE books ADD COLUMN tenant_erp_guid TEXT NULL
      CHECK (tenant_erp_guid IS NULL OR (${tenantGuidCheck('tenant_erp_guid')}));
    CREATE UNIQUE INDEX idx_core_books_book_tenant
      ON books(book_id, tenant_erp_guid);

    CREATE TRIGGER trg_core_books_tenant_immutable
    BEFORE UPDATE OF tenant_erp_guid ON books
    WHEN OLD.tenant_erp_guid IS NOT NULL
      AND NEW.tenant_erp_guid IS NOT OLD.tenant_erp_guid
    BEGIN
      SELECT RAISE(ABORT, 'Core book tenant identity is immutable once bound.');
    END;

    ALTER TABLE book_memberships RENAME TO book_memberships_legacy_v0;

    CREATE TABLE book_memberships (
      membership_id           TEXT PRIMARY KEY,
      book_id                 TEXT NOT NULL,
      actor_id                TEXT NULL,
      tenant_erp_guid         TEXT NULL CHECK (
        tenant_erp_guid IS NULL OR (${tenantGuidCheck('tenant_erp_guid')})
      ),
      principal_type          TEXT NULL CHECK (
        principal_type IS NULL OR principal_type IN ('human', 'integration', 'service_account')
      ),
      principal_id            TEXT NULL CHECK (
        principal_id IS NULL OR (
          length(principal_id) > 0
          AND principal_id = trim(principal_id)
          AND (
            principal_type NOT IN ('human', 'integration')
            OR (
              principal_id GLOB '[1-9]*'
              AND principal_id NOT GLOB '*[^0-9]*'
            )
          )
        )
      ),
      role_key                TEXT NOT NULL CHECK (role_key IN ('OWNER', 'ADMIN', 'PREPARER', 'APPROVER', 'TREASURER', 'AUDITOR', 'VIEWER')),
      can_prepare             INTEGER NOT NULL DEFAULT 0 CHECK (can_prepare IN (0, 1)),
      can_approve             INTEGER NOT NULL DEFAULT 0 CHECK (can_approve IN (0, 1)),
      can_release_funds       INTEGER NOT NULL DEFAULT 0 CHECK (can_release_funds IN (0, 1)),
      is_active               INTEGER NOT NULL DEFAULT 0 CHECK (is_active IN (0, 1)),
      membership_status       TEXT NOT NULL DEFAULT 'UNRESOLVED'
                                CHECK (membership_status IN ('UNRESOLVED', 'PENDING', 'ACTIVE', 'SUSPENDED', 'REVOKED', 'EXPIRED')),
      effective_from          TEXT NULL,
      effective_until         TEXT NULL,
      membership_version      INTEGER NOT NULL DEFAULT 1 CHECK (membership_version >= 1),
      capability_policy_version TEXT NULL,
      created_at              TEXT NOT NULL,
      updated_at              TEXT NULL,
      FOREIGN KEY (book_id) REFERENCES books(book_id) ON DELETE RESTRICT,
      FOREIGN KEY (book_id, tenant_erp_guid)
        REFERENCES books(book_id, tenant_erp_guid) ON DELETE RESTRICT,
      CHECK (
        effective_until IS NULL
        OR (effective_from IS NOT NULL AND effective_until > effective_from)
      ),
      CHECK (
        (
          tenant_erp_guid IS NULL
          AND principal_type IS NULL
          AND principal_id IS NULL
          AND actor_id IS NOT NULL
          AND membership_status = 'UNRESOLVED'
        )
        OR
        (
          tenant_erp_guid IS NOT NULL
          AND principal_type IS NOT NULL
          AND principal_id IS NOT NULL
          AND actor_id IS NULL
          AND membership_status <> 'UNRESOLVED'
          AND capability_policy_version IS NOT NULL
          AND length(trim(capability_policy_version)) > 0
          AND is_active = CASE WHEN membership_status = 'ACTIVE' THEN 1 ELSE 0 END
        )
      )
    );

    INSERT INTO book_memberships (
      membership_id, book_id, actor_id, tenant_erp_guid, principal_type, principal_id,
      role_key, can_prepare, can_approve, can_release_funds, is_active,
      membership_status, effective_from, effective_until, membership_version,
      capability_policy_version, created_at, updated_at
    )
    SELECT
      membership_id, book_id, actor_id, NULL, NULL, NULL,
      role_key, can_prepare, can_approve, can_release_funds, is_active,
      'UNRESOLVED', NULL, NULL, 1, NULL, created_at, NULL
    FROM book_memberships_legacy_v0;

    DROP TABLE book_memberships_legacy_v0;

    CREATE UNIQUE INDEX idx_core_memberships_legacy_subject
      ON book_memberships(book_id, actor_id, role_key)
      WHERE actor_id IS NOT NULL;

    CREATE UNIQUE INDEX idx_core_memberships_typed_current_subject
      ON book_memberships(book_id, tenant_erp_guid, principal_type, principal_id, role_key)
      WHERE tenant_erp_guid IS NOT NULL
        AND membership_status IN ('PENDING', 'ACTIVE', 'SUSPENDED');

    CREATE INDEX idx_core_memberships_exact_lookup
      ON book_memberships(book_id, tenant_erp_guid, principal_type, principal_id, membership_status);

    CREATE INDEX idx_core_memberships_book_status
      ON book_memberships(book_id, membership_status, role_key);

    CREATE TRIGGER trg_core_membership_subject_immutable
    BEFORE UPDATE OF membership_id, book_id, actor_id, tenant_erp_guid,
                     principal_type, principal_id, role_key
    ON book_memberships
    WHEN NEW.membership_id IS NOT OLD.membership_id
      OR NEW.book_id IS NOT OLD.book_id
      OR NEW.actor_id IS NOT OLD.actor_id
      OR NEW.tenant_erp_guid IS NOT OLD.tenant_erp_guid
      OR NEW.principal_type IS NOT OLD.principal_type
      OR NEW.principal_id IS NOT OLD.principal_id
      OR NEW.role_key IS NOT OLD.role_key
    BEGIN
      SELECT RAISE(ABORT, 'Core membership subject and role are immutable; create a new grant.');
    END;

    CREATE TRIGGER trg_core_membership_terminal_immutable
    BEFORE UPDATE ON book_memberships
    WHEN OLD.tenant_erp_guid IS NOT NULL
      AND OLD.membership_status IN ('REVOKED', 'EXPIRED')
    BEGIN
      SELECT RAISE(ABORT, 'Terminal Core memberships are immutable.');
    END;

    CREATE TRIGGER trg_core_membership_version_required
    BEFORE UPDATE ON book_memberships
    WHEN OLD.tenant_erp_guid IS NOT NULL
      AND OLD.membership_status NOT IN ('REVOKED', 'EXPIRED')
      AND (
        NEW.can_prepare IS NOT OLD.can_prepare
        OR NEW.can_approve IS NOT OLD.can_approve
        OR NEW.can_release_funds IS NOT OLD.can_release_funds
        OR NEW.membership_status IS NOT OLD.membership_status
        OR NEW.effective_from IS NOT OLD.effective_from
        OR NEW.effective_until IS NOT OLD.effective_until
        OR NEW.capability_policy_version IS NOT OLD.capability_policy_version
      )
      AND NEW.membership_version <> OLD.membership_version + 1
    BEGIN
      SELECT RAISE(ABORT, 'Core membership changes require the next membership_version.');
    END;

    CREATE TRIGGER trg_core_membership_version_monotonic
    BEFORE UPDATE OF membership_version ON book_memberships
    WHEN OLD.tenant_erp_guid IS NOT NULL
      AND NEW.membership_version <> OLD.membership_version + 1
    BEGIN
      SELECT RAISE(ABORT, 'Core membership_version must advance by exactly one.');
    END;

    CREATE TRIGGER trg_core_membership_no_delete
    BEFORE DELETE ON book_memberships
    BEGIN
      SELECT RAISE(ABORT, 'Core membership history is immutable and cannot be deleted.');
    END;
  `);
}

function migrateCoreSystemCurrencyBindingSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS core_system_book_bindings (
      system_slug TEXT PRIMARY KEY,
      erp_guid TEXT NOT NULL UNIQUE,
      path_generation_id TEXT NOT NULL UNIQUE,
      canonical_book_id TEXT NOT NULL UNIQUE,
      currency TEXT NOT NULL CHECK (
        length(currency) = 3
        AND currency = upper(currency)
        AND currency NOT GLOB '*[^A-Z]*'
      ),
      provisioning_state TEXT NOT NULL CHECK (
        provisioning_state IN ('PROVISIONING', 'ACTIVE', 'MANUAL_REPAIR')
      ),
      first_ledger_created INTEGER NOT NULL DEFAULT 0 CHECK (first_ledger_created IN (0, 1)),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      CHECK (canonical_book_id = system_slug),
      FOREIGN KEY (canonical_book_id, erp_guid)
        REFERENCES books(book_id, tenant_erp_guid) ON DELETE RESTRICT
    );

    CREATE TABLE IF NOT EXISTS core_system_currency_operations (
      system_slug TEXT PRIMARY KEY,
      erp_guid TEXT NOT NULL,
      path_generation_id TEXT NOT NULL,
      currency TEXT NOT NULL CHECK (
        length(currency) = 3
        AND currency = upper(currency)
        AND currency NOT GLOB '*[^A-Z]*'
      ),
      operation_kind TEXT NOT NULL CHECK (operation_kind = 'FIRST_LEDGER_PROVISIONING'),
      created_at TEXT NOT NULL,
      FOREIGN KEY (system_slug) REFERENCES core_system_book_bindings(system_slug) ON DELETE RESTRICT
    );

    CREATE TRIGGER IF NOT EXISTS trg_core_system_currency_operation_insert_guard
    BEFORE INSERT ON core_system_currency_operations
    WHEN NOT EXISTS (
      SELECT 1 FROM core_system_book_bindings binding
      WHERE binding.system_slug = NEW.system_slug
        AND binding.erp_guid = NEW.erp_guid
        AND binding.path_generation_id = NEW.path_generation_id
        AND binding.currency = NEW.currency
        AND binding.provisioning_state = 'PROVISIONING'
        AND binding.first_ledger_created = 0
    )
    BEGIN
      SELECT RAISE(ABORT, 'First-ledger provisioning reservation must match an unlocked Core system-book binding.');
    END;

    CREATE TRIGGER IF NOT EXISTS trg_core_system_currency_operation_immutable
    BEFORE UPDATE ON core_system_currency_operations
    BEGIN
      SELECT RAISE(ABORT, 'First-ledger provisioning reservations are immutable.');
    END;

    CREATE TRIGGER IF NOT EXISTS trg_core_system_currency_operation_no_delete
    BEFORE DELETE ON core_system_currency_operations
    BEGIN
      SELECT RAISE(ABORT, 'First-ledger provisioning reservations are retained and cannot be deleted.');
    END;

    CREATE TRIGGER IF NOT EXISTS trg_core_system_book_binding_insert_guard
    BEFORE INSERT ON core_system_book_bindings
    WHEN NOT EXISTS (
      SELECT 1 FROM books
      WHERE book_id = NEW.canonical_book_id
        AND tenant_erp_guid = NEW.erp_guid
        AND base_currency = NEW.currency
    )
    BEGIN
      SELECT RAISE(ABORT, 'Core system-book binding must match its canonical tenant book and currency.');
    END;

    CREATE TRIGGER IF NOT EXISTS trg_core_system_book_binding_identity_immutable
    BEFORE UPDATE OF system_slug, erp_guid, path_generation_id, canonical_book_id
    ON core_system_book_bindings
    WHEN NEW.system_slug IS NOT OLD.system_slug
      OR NEW.erp_guid IS NOT OLD.erp_guid
      OR NEW.path_generation_id IS NOT OLD.path_generation_id
      OR NEW.canonical_book_id IS NOT OLD.canonical_book_id
    BEGIN
      SELECT RAISE(ABORT, 'Core system-book binding identity is immutable.');
    END;

    CREATE TRIGGER IF NOT EXISTS trg_core_system_book_binding_currency_immutable
    BEFORE UPDATE OF currency ON core_system_book_bindings
    WHEN NEW.currency IS NOT OLD.currency
      AND (
        OLD.first_ledger_created = 1
        OR EXISTS (
          SELECT 1 FROM core_system_currency_operations operation
          WHERE operation.system_slug = OLD.system_slug
        )
      )
    BEGIN
      SELECT RAISE(ABORT, 'Core system functional currency is locked after its first ledger.');
    END;

    -- Separate guard name keeps this rule installable on Core databases
    -- that already have the original first-ledger currency trigger.
    CREATE TRIGGER IF NOT EXISTS trg_core_system_book_binding_currency_reservation_guard
    BEFORE UPDATE OF currency ON core_system_book_bindings
    WHEN NEW.currency IS NOT OLD.currency
      AND EXISTS (
        SELECT 1 FROM core_system_currency_operations operation
        WHERE operation.system_slug = OLD.system_slug
      )
    BEGIN
      SELECT RAISE(ABORT, 'Core system functional currency is locked once first-ledger provisioning begins or its first ledger exists.');
    END;

    CREATE TRIGGER IF NOT EXISTS trg_core_system_book_binding_currency_sync
    AFTER UPDATE OF currency ON core_system_book_bindings
    WHEN NEW.currency IS NOT OLD.currency
      AND OLD.first_ledger_created = 0
      AND NOT EXISTS (
        SELECT 1 FROM core_system_currency_operations operation
        WHERE operation.system_slug = OLD.system_slug
      )
    BEGIN
      UPDATE books
      SET base_currency = NEW.currency, updated_at = NEW.updated_at
      WHERE book_id = NEW.canonical_book_id
        AND tenant_erp_guid = NEW.erp_guid;
    END;

    CREATE TRIGGER IF NOT EXISTS trg_core_system_book_binding_first_ledger_requires_reservation
    BEFORE UPDATE OF first_ledger_created ON core_system_book_bindings
    WHEN OLD.first_ledger_created = 0
      AND NEW.first_ledger_created = 1
      AND NOT EXISTS (
        SELECT 1 FROM core_system_currency_operations operation
        WHERE operation.system_slug = OLD.system_slug
          AND operation.erp_guid = OLD.erp_guid
          AND operation.path_generation_id = OLD.path_generation_id
          AND operation.currency = OLD.currency
      )
    BEGIN
      SELECT RAISE(ABORT, 'First-ledger activation requires a matching durable provisioning reservation.');
    END;

    CREATE TRIGGER IF NOT EXISTS trg_core_system_book_binding_first_ledger_monotonic
    BEFORE UPDATE OF first_ledger_created ON core_system_book_bindings
    WHEN OLD.first_ledger_created = 1 AND NEW.first_ledger_created <> 1
    BEGIN
      SELECT RAISE(ABORT, 'Core first-ledger state cannot be reversed.');
    END;

    CREATE TRIGGER IF NOT EXISTS trg_core_system_book_binding_no_delete
    BEFORE DELETE ON core_system_book_bindings
    BEGIN
      SELECT RAISE(ABORT, 'Core system-book currency bindings are retained and cannot be deleted.');
    END;

    CREATE TRIGGER IF NOT EXISTS trg_core_book_currency_matches_system_insert
    BEFORE INSERT ON books
    WHEN NEW.tenant_erp_guid IS NOT NULL
      AND EXISTS (
        SELECT 1 FROM core_system_book_bindings binding
        WHERE binding.erp_guid = NEW.tenant_erp_guid
          AND binding.currency <> NEW.base_currency
      )
    BEGIN
      SELECT RAISE(ABORT, 'Core book currency must match its owning Bookkeeping System.');
    END;

    CREATE TRIGGER IF NOT EXISTS trg_core_book_currency_matches_system_update
    BEFORE UPDATE OF base_currency, tenant_erp_guid ON books
    WHEN NEW.tenant_erp_guid IS NOT NULL
      AND EXISTS (
        SELECT 1 FROM core_system_book_bindings binding
        WHERE binding.erp_guid = NEW.tenant_erp_guid
          AND (
            binding.currency <> NEW.base_currency
            OR binding.first_ledger_created = 1
              AND NEW.base_currency <> OLD.base_currency
          )
      )
    BEGIN
      SELECT RAISE(ABORT, 'Core book currency must match the immutable Bookkeeping System functional currency.');
    END;
  `);
}

export function ensureCoreSchema(db) {
  db.exec(`
    -- Domain A: Book Tenancy & Governance Context
    CREATE TABLE IF NOT EXISTS books (
      book_id              TEXT PRIMARY KEY,
      name                 TEXT NOT NULL,
      base_currency        TEXT NOT NULL CHECK (length(base_currency) = 3),
      profile_mode         TEXT NOT NULL CHECK (profile_mode IN ('MULTI_USER_SOD', 'SOLE_TRADER', 'PERSONAL_BOOK')),
      fiscal_year_start_md TEXT NOT NULL DEFAULT '07-01',
      status               TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'ARCHIVED')),
      created_at           TEXT NOT NULL,
      updated_at           TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS book_memberships (
      membership_id     TEXT PRIMARY KEY,
      book_id           TEXT NOT NULL REFERENCES books(book_id) ON DELETE CASCADE,
      actor_id          TEXT NOT NULL,
      role_key          TEXT NOT NULL CHECK (role_key IN ('OWNER', 'ADMIN', 'PREPARER', 'APPROVER', 'TREASURER', 'AUDITOR', 'VIEWER')),
      can_prepare       INTEGER NOT NULL DEFAULT 0 CHECK (can_prepare IN (0, 1)),
      can_approve       INTEGER NOT NULL DEFAULT 0 CHECK (can_approve IN (0, 1)),
      can_release_funds INTEGER NOT NULL DEFAULT 0 CHECK (can_release_funds IN (0, 1)),
      is_active         INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
      created_at        TEXT NOT NULL,
      UNIQUE (book_id, actor_id, role_key)
    );

    CREATE TABLE IF NOT EXISTS sod_policies (
      policy_id              TEXT PRIMARY KEY,
      book_id                TEXT NOT NULL REFERENCES books(book_id) ON DELETE CASCADE,
      action_scope           TEXT NOT NULL,
      enforce_maker_checker  INTEGER NOT NULL DEFAULT 1 CHECK (enforce_maker_checker IN (0, 1)),
      allow_self_attested    INTEGER NOT NULL DEFAULT 0 CHECK (allow_self_attested IN (0, 1)),
      min_approvers          INTEGER NOT NULL DEFAULT 1 CHECK (min_approvers >= 1),
      amount_threshold_cents INTEGER NULL,
      updated_at             TEXT NOT NULL,
      UNIQUE (book_id, action_scope)
    );

    -- Domain B: Request, Batch & Idempotency Correlation
    CREATE TABLE IF NOT EXISTS idempotency_records (
      idempotency_record_id TEXT PRIMARY KEY,
      book_id               TEXT NOT NULL REFERENCES books(book_id) ON DELETE CASCADE,
      scope_key             TEXT NOT NULL,
      idempotency_key       TEXT NOT NULL,
      request_hash          TEXT NOT NULL CHECK (length(request_hash) = 64),
      resource_type         TEXT NOT NULL,
      resource_id           TEXT NOT NULL,
      response_status_code  INTEGER NOT NULL,
      response_body_json    TEXT NOT NULL,
      created_at            TEXT NOT NULL,
      expires_at            TEXT NULL,
      UNIQUE (book_id, scope_key, idempotency_key)
    );

    -- Domain C: Universal Party Master
    CREATE TABLE IF NOT EXISTS parties (
      party_id             TEXT PRIMARY KEY,
      book_id              TEXT NOT NULL REFERENCES books(book_id) ON DELETE CASCADE,
      party_type           TEXT NOT NULL CHECK (party_type IN ('ORGANIZATION', 'INDIVIDUAL', 'BANK_OR_LENDER', 'GOVERNMENT_AGENCY')),
      legal_name           TEXT NOT NULL,
      display_name         TEXT NOT NULL,
      tax_identifier_type  TEXT NULL,
      tax_identifier_value TEXT NULL,
      country_code         TEXT NULL,
      contact_email        TEXT NULL,
      status               TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'INACTIVE', 'ARCHIVED')),
      created_at           TEXT NOT NULL,
      updated_at           TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS party_roles (
      party_role_id     TEXT PRIMARY KEY,
      book_id           TEXT NOT NULL REFERENCES books(book_id) ON DELETE CASCADE,
      party_id          TEXT NOT NULL REFERENCES parties(party_id) ON DELETE CASCADE,
      role_type         TEXT NOT NULL CHECK (role_type IN ('CUSTOMER', 'SUPPLIER', 'LENDER', 'BORROWER', 'LESSOR', 'EMPLOYEE', 'TAX_AUTHORITY')),
      is_primary        INTEGER NOT NULL DEFAULT 0 CHECK (is_primary IN (0, 1)),
      external_ref_code TEXT NULL,
      created_at        TEXT NOT NULL,
      UNIQUE (book_id, party_id, role_type)
    );

    CREATE TABLE IF NOT EXISTS party_payment_rails (
      payment_rail_id       TEXT PRIMARY KEY,
      book_id               TEXT NOT NULL REFERENCES books(book_id) ON DELETE CASCADE,
      party_id              TEXT NOT NULL REFERENCES parties(party_id) ON DELETE CASCADE,
      rail_type             TEXT NOT NULL CHECK (rail_type IN ('AU_BSB_ACCT', 'IBAN', 'SWIFT', 'ACH_ROUTING', 'PAYID', 'CARD_TOKEN')),
      account_holder_name   TEXT NOT NULL,
      routing_or_bsb_code   TEXT NULL,
      account_number_masked TEXT NOT NULL,
      currency_code         TEXT NOT NULL CHECK (length(currency_code) = 3),
      is_verified           INTEGER NOT NULL DEFAULT 0 CHECK (is_verified IN (0, 1)),
      verified_at           TEXT NULL,
      verified_by_actor_id  TEXT NULL,
      is_default            INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0, 1))
    );

    -- Domain D: Evidence Vault, Dated FX Rates & Baseline Confidence
    CREATE TABLE IF NOT EXISTS evidence_documents (
      evidence_doc_id      TEXT PRIMARY KEY,
      book_id              TEXT NOT NULL REFERENCES books(book_id) ON DELETE CASCADE,
      party_id             TEXT NULL REFERENCES parties(party_id) ON DELETE SET NULL,
      doc_category         TEXT NOT NULL CHECK (doc_category IN ('BANK_STATEMENT', 'RATE_NOTICE', 'LOAN_CONTRACT', 'LEASE_AGREEMENT', 'INVOICE', 'RECEIPT', 'DISPUTE_PACK', 'OTHER')),
      title                TEXT NOT NULL,
      storage_uri          TEXT NOT NULL,
      mime_type            TEXT NOT NULL,
      file_size_bytes      INTEGER NOT NULL CHECK (file_size_bytes >= 0),
      sha256_hex           TEXT NOT NULL CHECK (length(sha256_hex) = 64),
      document_date        TEXT NULL,
      uploaded_by_actor_id TEXT NOT NULL,
      request_id           TEXT NULL,
      created_at           TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS fx_rates (
      fx_rate_id      TEXT PRIMARY KEY,
      book_id         TEXT NOT NULL REFERENCES books(book_id) ON DELETE CASCADE,
      from_currency   TEXT NOT NULL CHECK (length(from_currency) = 3),
      to_currency     TEXT NOT NULL CHECK (length(to_currency) = 3),
      rate_date       TEXT NOT NULL,
      rate_scaled_int INTEGER NOT NULL CHECK (rate_scaled_int > 0),
      rate_scale      INTEGER NOT NULL DEFAULT 1000000 CHECK (rate_scale > 0),
      source_label    TEXT NOT NULL,
      evidence_doc_id TEXT NULL REFERENCES evidence_documents(evidence_doc_id) ON DELETE SET NULL,
      created_at      TEXT NOT NULL,
      UNIQUE (book_id, from_currency, to_currency, rate_date, source_label),
      CHECK (from_currency <> to_currency)
    );

    CREATE TABLE IF NOT EXISTS baseline_items (
      baseline_item_id   TEXT PRIMARY KEY,
      book_id            TEXT NOT NULL REFERENCES books(book_id) ON DELETE CASCADE,
      target_module      TEXT NOT NULL,
      target_entity_type TEXT NOT NULL,
      target_entity_ref  TEXT NULL,
      baseline_date      TEXT NOT NULL,
      amount_cents       INTEGER NOT NULL,
      currency_code      TEXT NOT NULL CHECK (length(currency_code) = 3),
      confidence_status  TEXT NOT NULL CHECK (confidence_status IN ('VERIFIED', 'ESTIMATED', 'NEEDS_RESEARCH')),
      research_notes     TEXT NULL,
      evidence_doc_id    TEXT NULL REFERENCES evidence_documents(evidence_doc_id) ON DELETE SET NULL,
      resolved_at        TEXT NULL,
      created_at         TEXT NOT NULL,
      updated_at         TEXT NOT NULL
    );

    -- Domain E: Immutable Append-Only Audit Trail
    CREATE TABLE IF NOT EXISTS audit_log_entries (
      seq_id            INTEGER PRIMARY KEY AUTOINCREMENT,
      audit_entry_id    TEXT NOT NULL UNIQUE,
      book_id           TEXT NOT NULL REFERENCES books(book_id) ON DELETE RESTRICT,
      occurred_at       TEXT NOT NULL,
      actor_id          TEXT NOT NULL,
      profile_mode      TEXT NOT NULL,
      governance_mode   TEXT NOT NULL DEFAULT 'UNKNOWN',
      sod_mode          TEXT NOT NULL DEFAULT 'UNKNOWN',
      self_attested     INTEGER NOT NULL DEFAULT 0 CHECK (self_attested IN (0, 1)),
      module_key        TEXT NOT NULL,
      action_type       TEXT NOT NULL,
      entity_type       TEXT NOT NULL,
      entity_id         TEXT NOT NULL,
      request_id        TEXT NOT NULL,
      correlation_id    TEXT NULL,
      batch_id          TEXT NULL,
      idempotency_key   TEXT NULL,
      before_state_json TEXT NULL,
      after_state_json  TEXT NULL,
      prev_hash         TEXT NOT NULL DEFAULT '',
      row_hash          TEXT NOT NULL
    );

    CREATE TRIGGER IF NOT EXISTS trg_core_audit_no_update
    BEFORE UPDATE ON audit_log_entries
    BEGIN
      SELECT RAISE(ABORT, 'audit_log_entries is append-only and cannot be updated.');
    END;

    CREATE TRIGGER IF NOT EXISTS trg_core_audit_no_delete
    BEFORE DELETE ON audit_log_entries
    BEGIN
      SELECT RAISE(ABORT, 'audit_log_entries is append-only and cannot be deleted.');
    END;

    CREATE INDEX IF NOT EXISTS idx_core_parties_book ON parties(book_id, status);
    CREATE INDEX IF NOT EXISTS idx_core_evidence_book ON evidence_documents(book_id, doc_category);
    CREATE INDEX IF NOT EXISTS idx_core_fx_lookup ON fx_rates(book_id, from_currency, to_currency, rate_date DESC);
    CREATE INDEX IF NOT EXISTS idx_core_baselines_open ON baseline_items(book_id, confidence_status);
    CREATE INDEX IF NOT EXISTS idx_core_audit_book ON audit_log_entries(book_id, seq_id);

    -- Layer 1: Discovery & Baseline Calibration Wizard (V2.1)
    CREATE TABLE IF NOT EXISTS onboarding_sessions (
      book_id                 TEXT PRIMARY KEY REFERENCES books(book_id) ON DELETE CASCADE,
      book_profile            TEXT NOT NULL CHECK (book_profile IN ('PERSONAL', 'BUSINESS')),
      question_pack_id        TEXT NOT NULL,
      onboarding_state        TEXT NOT NULL DEFAULT 'DISCOVERY'
                                CHECK (onboarding_state IN ('DISCOVERY', 'CALIBRATING', 'READY_FOR_CUTOVER', 'LIVE')),
      observation_window_days INTEGER NOT NULL DEFAULT 60,
      cutover_date            TEXT,
      known_gaps_override     INTEGER NOT NULL DEFAULT 0 CHECK (known_gaps_override IN (0, 1)),
      opening_journal_id      INTEGER,
      cutover_committed_at    TEXT,
      created_at              TEXT NOT NULL,
      updated_at              TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS onboarding_discovery_items (
      item_id                 TEXT PRIMARY KEY,
      book_id                 TEXT NOT NULL REFERENCES onboarding_sessions(book_id) ON DELETE CASCADE,
      prompt_key              TEXT NOT NULL,
      title                   TEXT NOT NULL,
      category                TEXT NOT NULL,
      account_class           TEXT NOT NULL CHECK (account_class IN ('asset', 'liability', 'income', 'expense')),
      impact_tier             TEXT NOT NULL CHECK (impact_tier IN ('BLOCKING_ANCHOR', 'MATERIAL_RECURRING', 'MINOR_OPTIONAL')),
      confidence_status       TEXT NOT NULL DEFAULT 'NEEDS_RESEARCH'
                                CHECK (confidence_status IN ('VERIFIED', 'ESTIMATED', 'NEEDS_RESEARCH')),
      amount_cents            INTEGER NOT NULL DEFAULT 0,
      cadence                 TEXT NOT NULL DEFAULT 'MONTHLY'
                                CHECK (cadence IN ('DAILY', 'WEEKLY', 'FORTNIGHTLY', 'MONTHLY', 'QUARTERLY', 'ANNUAL', 'ONE_OFF')),
      next_due_date           TEXT,
      funding_account_ref     TEXT,
      target_module           TEXT NOT NULL DEFAULT 'entry.books',
      where_to_look_hint      TEXT NOT NULL DEFAULT '',
      notes                   TEXT,
      is_provisional          INTEGER NOT NULL DEFAULT 0 CHECK (is_provisional IN (0, 1)),
      created_at              TEXT NOT NULL,
      updated_at              TEXT NOT NULL,
      UNIQUE (book_id, prompt_key)
    );

    CREATE TABLE IF NOT EXISTS onboarding_staging_transactions (
      staging_tx_id           TEXT PRIMARY KEY,
      book_id                 TEXT NOT NULL REFERENCES onboarding_sessions(book_id) ON DELETE CASCADE,
      tx_date                 TEXT NOT NULL,
      merchant_raw            TEXT NOT NULL,
      merchant_normalized     TEXT NOT NULL,
      amount_cents            INTEGER NOT NULL,
      category                TEXT,
      is_owner_drawing_suspect INTEGER NOT NULL DEFAULT 0 CHECK (is_owner_drawing_suspect IN (0, 1)),
      owner_tag_status        TEXT NOT NULL DEFAULT 'NONE'
                                CHECK (owner_tag_status IN ('NONE', 'BUSINESS', 'PERSONAL_DRAWING')),
      matched_item_id         TEXT,
      created_at              TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_core_onboarding_items ON onboarding_discovery_items(book_id, impact_tier, confidence_status);
    CREATE INDEX IF NOT EXISTS idx_core_onboarding_staging ON onboarding_staging_transactions(book_id, tx_date);
  `);
}

export function openCoreDatabase(dbPath = ':memory:') {
  const existedBeforeOpen = dbPath !== ':memory:' && fs.existsSync(dbPath);
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  try {
    db.exec('PRAGMA foreign_keys = ON;');
    db.exec('PRAGMA busy_timeout = 5000;');
    if (dbPath !== ':memory:') {
      db.exec('PRAGMA journal_mode = WAL;');
    }

    const hasExistingCoreSchema = Boolean(db.prepare(
      "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name IN ('books', 'book_memberships') LIMIT 1"
    ).get());
    const currentVersion = Number(db.prepare('PRAGMA user_version').get().user_version || 0);
    if (existedBeforeOpen && hasExistingCoreSchema && currentVersion < 2) {
      const checkpoint = db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get();
      if (Number(checkpoint?.busy || 0) !== 0) {
        throw new Error('Core schema backup could not obtain a complete SQLite WAL checkpoint.');
      }
      const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
      const backupLabel = currentVersion < 1
        ? 'core-membership-v1'
        : 'core-system-book-currency-v2';
      const backupPath = `${dbPath}.pre-${backupLabel}-${timestamp}.bak`;
      fs.copyFileSync(dbPath, backupPath, fs.constants.COPYFILE_EXCL);
    }

    const migrations = [
      {
        version: 1,
        name: 'typed_core_book_membership_subject_and_lifecycle_fields',
        up: migrateTypedCoreMembershipSchema,
      },
      {
        version: 2,
        name: 'core_system_book_currency_binding',
        up: migrateCoreSystemCurrencyBindingSchema,
      },
    ];
    const migrationOptions = {
      dbName: 'core',
      dbPath,
      appVersion: APP_VERSION,
      minSupported: 1,
      migrations,
    };
    // Reject a database created by a newer binary before any idempotent
    // baseline schema initialisation can modify it.
    runMigrations(db, { ...migrationOptions, dryRun: true });
    ensureCoreSchema(db);
    runMigrations(db, migrationOptions);
    return db;
  } catch (error) {
    try { db.close(); } catch { /* preserve the migration/backup failure */ }
    throw error;
  }
}
