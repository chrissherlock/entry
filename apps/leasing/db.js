/**
 * Isolated SQLite Database for Standalone `erp.leasing` Service
 * (`apps/leasing/db.js`).
 *
 * Completely independent of `erp.books` SQLite tables — stores generic
 * LESSOR / LESSEE master & single lease contracts, assets, flexible payment
 * schedules, casualty/stipulated loss schedules, local configuration, and a
 * local transactional `outbox_events` table.
 */

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ensureLocalConfigTable } from '../../packages/shared-config/index.js';

function applyLeasingSchema(db) {
  ensureLocalConfigTable(db);
  db.exec(`
    CREATE TABLE IF NOT EXISTS lease_contracts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      entity_id TEXT NOT NULL DEFAULT 'default',
      ledger_id INTEGER NOT NULL DEFAULT 1,
      role TEXT NOT NULL DEFAULT 'LESSEE' CHECK (role IN ('LESSOR', 'LESSEE')),
      lease_type TEXT NOT NULL DEFAULT 'finance'
        CHECK (lease_type IN ('finance', 'operating', 'service', 'novated')),
      is_master_lease INTEGER NOT NULL DEFAULT 0 CHECK (is_master_lease IN (0, 1)),
      parent_master_id INTEGER REFERENCES lease_contracts(id) ON DELETE SET NULL,
      contract_number TEXT NOT NULL DEFAULT '',
      title TEXT NOT NULL,
      counterparty_name TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'draft'
        CHECK (status IN ('draft', 'accepted', 'active', 'modified', 'terminated_early', 'casualty_settled', 'expired')),
      currency TEXT NOT NULL DEFAULT 'AUD',
      interim_start_date TEXT,
      primary_start_date TEXT,
      maturity_date TEXT,
      commitment_fee_cents INTEGER NOT NULL DEFAULT 0,
      nonutilization_fee_cents INTEGER NOT NULL DEFAULT 0,
      purchase_option_type TEXT NOT NULL DEFAULT 'none'
        CHECK (purchase_option_type IN ('none', 'fmv', 'fixed_price')),
      purchase_option_cents INTEGER NOT NULL DEFAULT 0,
      renewal_option_notes TEXT NOT NULL DEFAULT '',
      rofr_enabled INTEGER NOT NULL DEFAULT 0 CHECK (rofr_enabled IN (0, 1)),
      upgrade_rights_notes TEXT NOT NULL DEFAULT '',
      sublease_allowed INTEGER NOT NULL DEFAULT 0 CHECK (sublease_allowed IN (0, 1)),
      lessor_put_notes TEXT NOT NULL DEFAULT '',
      default_remedies_notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );

    CREATE TABLE IF NOT EXISTS lease_assets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      contract_id INTEGER NOT NULL REFERENCES lease_contracts(id) ON DELETE CASCADE,
      asset_tag TEXT NOT NULL DEFAULT '',
      description TEXT NOT NULL,
      serial_number TEXT NOT NULL DEFAULT '',
      location TEXT NOT NULL DEFAULT '',
      unit_cost_cents INTEGER NOT NULL DEFAULT 0,
      quantity REAL NOT NULL DEFAULT 1,
      soft_costs_cents INTEGER NOT NULL DEFAULT 0,
      delivery_date TEXT,
      acceptance_date TEXT,
      ownership_marking TEXT NOT NULL DEFAULT '',
      waiver_ref TEXT NOT NULL DEFAULT '',
      lien_filing_ref TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'ordered'
        CHECK (status IN ('ordered', 'delivered', 'accepted', 'active', 'casualty', 'disposed')),
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );

    CREATE TABLE IF NOT EXISTS lease_schedules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      contract_id INTEGER NOT NULL REFERENCES lease_contracts(id) ON DELETE CASCADE,
      asset_id INTEGER REFERENCES lease_assets(id) ON DELETE SET NULL,
      effective_from TEXT NOT NULL,
      effective_to TEXT,
      frequency TEXT NOT NULL DEFAULT 'monthly'
        CHECK (frequency IN ('fortnightly', 'monthly', 'quarterly', 'semiannual', 'annual')),
      timing TEXT NOT NULL DEFAULT 'advance' CHECK (timing IN ('advance', 'arrears')),
      payment_structure TEXT NOT NULL DEFAULT 'level' CHECK (payment_structure IN ('level', 'stepped')),
      amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0),
      rate_adjustment_clause TEXT NOT NULL DEFAULT '',
      tax_adjustment_clause TEXT NOT NULL DEFAULT '',
      grace_period_days INTEGER NOT NULL DEFAULT 5,
      late_fee_pct REAL NOT NULL DEFAULT 0,
      novated_pre_tax_cents INTEGER NOT NULL DEFAULT 0,
      novated_post_tax_cents INTEGER NOT NULL DEFAULT 0,
      fbt_treatment TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );

    CREATE TABLE IF NOT EXISTS lease_loss_schedules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      contract_id INTEGER NOT NULL REFERENCES lease_contracts(id) ON DELETE CASCADE,
      period_number INTEGER NOT NULL,
      effective_date TEXT NOT NULL,
      stipulated_loss_value_cents INTEGER NOT NULL DEFAULT 0,
      termination_value_cents INTEGER NOT NULL DEFAULT 0,
      insurance_offset_cents INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS outbox_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      idempotency_key TEXT NOT NULL UNIQUE,
      contract_id INTEGER REFERENCES lease_contracts(id) ON DELETE SET NULL,
      event_type TEXT NOT NULL,
      entity_id TEXT NOT NULL DEFAULT 'default',
      ledger_id INTEGER NOT NULL DEFAULT 1,
      effective_date TEXT NOT NULL,
      external_ref TEXT NOT NULL DEFAULT '',
      description TEXT NOT NULL DEFAULT '',
      payload_json TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'leased', 'posted', 'failed', 'dead_letter', 'corrected', 'replayed')),
      attempts INTEGER NOT NULL DEFAULT 0,
      next_retry_at TEXT,
      last_error TEXT NOT NULL DEFAULT '',
      journal_entry_id INTEGER,
      request_id TEXT NOT NULL DEFAULT '',
      posted_at TEXT,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );

    CREATE INDEX IF NOT EXISTS idx_leasing_contracts_scope
      ON lease_contracts(entity_id, ledger_id, status);
    CREATE INDEX IF NOT EXISTS idx_leasing_outbox_status
      ON outbox_events(status, next_retry_at, id);
    CREATE INDEX IF NOT EXISTS idx_leasing_outbox_aggregate_order
      ON outbox_events(contract_id, id, status);

    CREATE TABLE IF NOT EXISTS lease_parties (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      contract_id INTEGER NOT NULL REFERENCES lease_contracts(id) ON DELETE CASCADE,
      schedule_id INTEGER REFERENCES lease_schedules(id) ON DELETE SET NULL,
      party_entity_id TEXT NOT NULL,
      party_name TEXT NOT NULL DEFAULT '',
      role TEXT NOT NULL CHECK (role IN (
        'LESSOR', 'LESSEE', 'NOVATING_EMPLOYER', 'PACKAGING_PROVIDER',
        'VENDOR', 'GUARANTOR', 'BROKER_ADVISER', 'EQUITY_PARTICIPANT',
        'DEBT_PARTICIPANT', 'OWNER_TRUSTEE', 'INDENTURE_TRUSTEE',
        'SERVICER', 'BACKUP_SERVICER', 'LOCKBOX_AGENT'
      )),
      share_pct REAL NOT NULL DEFAULT 100,
      guaranty_type TEXT NOT NULL DEFAULT '',
      guaranty_cap_cents INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );

    CREATE TABLE IF NOT EXISTS lease_payment_lines (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      contract_id INTEGER NOT NULL REFERENCES lease_contracts(id) ON DELETE CASCADE,
      schedule_id INTEGER REFERENCES lease_schedules(id) ON DELETE SET NULL,
      period_no INTEGER NOT NULL,
      rent_type TEXT NOT NULL DEFAULT 'BASE' CHECK (rent_type IN ('SUPPLEMENTAL', 'INTERIM', 'BASE', 'RENEWAL', 'CONTINGENT', 'FEE')),
      due_date TEXT NOT NULL,
      amount_due_cents INTEGER NOT NULL CHECK (amount_due_cents >= 0),
      executory_cost_cents INTEGER NOT NULL DEFAULT 0,
      tax_cents INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'SCHEDULED' CHECK (status IN ('SCHEDULED', 'BILLED', 'PAID', 'OVERDUE', 'WRITTEN_OFF')),
      paid_date TEXT,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );

    CREATE TABLE IF NOT EXISTS lease_classifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      contract_id INTEGER NOT NULL REFERENCES lease_contracts(id) ON DELETE CASCADE,
      schedule_id INTEGER REFERENCES lease_schedules(id) ON DELETE SET NULL,
      accounting_standard TEXT NOT NULL DEFAULT 'AASB16_IFRS16' CHECK (accounting_standard IN ('AASB16_IFRS16', 'ASC842', 'FAS13')),
      classification TEXT NOT NULL CHECK (classification IN (
        'ROU_SINGLE', 'FINANCE', 'OPERATING', 'SALES_TYPE', 'DIRECT_FINANCING',
        'EXEMPT_SHORT_TERM', 'EXEMPT_LOW_VALUE'
      )),
      economic_life_months INTEGER NOT NULL DEFAULT 60,
      fair_market_value_cents INTEGER NOT NULL DEFAULT 0,
      discount_rate_annual REAL NOT NULL DEFAULT 0.06,
      discount_rate_type TEXT NOT NULL DEFAULT 'IBR' CHECK (discount_rate_type IN ('IMPLICIT', 'IBR', 'RISK_FREE')),
      pv_mlp_cents INTEGER NOT NULL DEFAULT 0,
      initial_rou_asset_cents INTEGER NOT NULL DEFAULT 0,
      initial_direct_costs_cents INTEGER NOT NULL DEFAULT 0,
      lease_incentives_cents INTEGER NOT NULL DEFAULT 0,
      booked_residual_cents INTEGER NOT NULL DEFAULT 0,
      unguaranteed_residual_cents INTEGER NOT NULL DEFAULT 0,
      tax_true_lease_pass INTEGER NOT NULL DEFAULT 1 CHECK (tax_true_lease_pass IN (0, 1)),
      irc_467_flag INTEGER NOT NULL DEFAULT 0 CHECK (irc_467_flag IN (0, 1)),
      macrs_or_ato_class TEXT NOT NULL DEFAULT '',
      approved_by TEXT,
      approved_at TEXT,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );

    CREATE TABLE IF NOT EXISTS lease_accounting_schedules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      contract_id INTEGER NOT NULL REFERENCES lease_contracts(id) ON DELETE CASCADE,
      classification_id INTEGER REFERENCES lease_classifications(id) ON DELETE CASCADE,
      accounting_standard TEXT NOT NULL DEFAULT 'AASB16_IFRS16',
      period_no INTEGER NOT NULL,
      period_date TEXT NOT NULL,
      opening_liability_cents INTEGER NOT NULL DEFAULT 0,
      interest_expense_cents INTEGER NOT NULL DEFAULT 0,
      lease_payment_cents INTEGER NOT NULL DEFAULT 0,
      closing_liability_cents INTEGER NOT NULL DEFAULT 0,
      opening_rou_asset_cents INTEGER NOT NULL DEFAULT 0,
      rou_amortization_cents INTEGER NOT NULL DEFAULT 0,
      closing_rou_asset_cents INTEGER NOT NULL DEFAULT 0,
      straight_line_expense_cents INTEGER NOT NULL DEFAULT 0,
      lessor_unearned_income_amort_cents INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS lease_options (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      contract_id INTEGER NOT NULL REFERENCES lease_contracts(id) ON DELETE CASCADE,
      option_type TEXT NOT NULL CHECK (option_type IN (
        'PURCHASE_FMV', 'PURCHASE_FIXED', 'RENEWAL_FMV', 'RENEWAL_FIXED',
        'EARLY_TERMINATION', 'ROFR', 'UPGRADE', 'PUT'
      )),
      reasonably_certain_flag INTEGER NOT NULL DEFAULT 0 CHECK (reasonably_certain_flag IN (0, 1)),
      notice_start_days INTEGER NOT NULL DEFAULT 180,
      notice_end_days INTEGER NOT NULL DEFAULT 90,
      exercise_price_cents INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'EXERCISED', 'EXPIRED', 'WAIVED')),
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );

    CREATE TABLE IF NOT EXISTS lease_compliance_docs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      contract_id INTEGER NOT NULL REFERENCES lease_contracts(id) ON DELETE CASCADE,
      doc_type TEXT NOT NULL CHECK (doc_type IN (
        'UCC1', 'PPSR', 'INSURANCE_PD', 'INSURANCE_LIAB', 'LANDLORD_WAIVER',
        'ACCEPTANCE_CERT', 'DEED_OF_NOVATION', 'RESOLUTION', 'LEGAL_OPINION', 'TRAC_CERT'
      )),
      reference_no TEXT NOT NULL DEFAULT '',
      jurisdiction TEXT NOT NULL DEFAULT 'AU',
      effective_date TEXT,
      expiry_date TEXT,
      status TEXT NOT NULL DEFAULT 'VERIFIED' CHECK (status IN ('PENDING', 'VERIFIED', 'EXPIRING', 'EXPIRED')),
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );

    CREATE TABLE IF NOT EXISTS lease_credit_reviews (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      contract_id INTEGER NOT NULL REFERENCES lease_contracts(id) ON DELETE CASCADE,
      lessee_entity_id TEXT NOT NULL DEFAULT 'default',
      review_date TEXT NOT NULL,
      credit_grade TEXT NOT NULL DEFAULT 'GOOD' CHECK (credit_grade IN ('EXCELLENT', 'GOOD', 'SPECIAL_MENTION', 'SUBSTANDARD', 'DOUBTFUL')),
      audit_grade TEXT NOT NULL DEFAULT '',
      watch_list_flag INTEGER NOT NULL DEFAULT 0 CHECK (watch_list_flag IN (0, 1)),
      requested_amount_cents INTEGER NOT NULL DEFAULT 0,
      committee_approved_by TEXT,
      committee_approved_at TEXT,
      decision TEXT NOT NULL DEFAULT 'PENDING' CHECK (decision IN ('PENDING', 'APPROVED', 'REJECTED')),
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );

    CREATE TABLE IF NOT EXISTS lease_role_assignments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      book_id TEXT NOT NULL DEFAULT 'default',
      user_id TEXT NOT NULL,
      role_key TEXT NOT NULL CHECK (role_key IN (
        'LEASING_ADMIN', 'LEASING_ORIGINATOR', 'CREDIT_UNDERWRITER',
        'CREDIT_COMMITTEE_APPROVER', 'LEASE_ADMINISTRATOR', 'LEASE_ACCOUNTANT',
        'COLLECTIONS_SPECIALIST', 'NOVATED_PACKAGING_ADMIN', 'LEASING_AUDITOR',
        'LEASING_VIEWER', 'BOOK_OWNER'
      )),
      approval_limit_cents INTEGER NOT NULL DEFAULT 0,
      granted_by TEXT NOT NULL DEFAULT 'system',
      granted_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      revoked_at TEXT
    );

    CREATE TABLE IF NOT EXISTS lease_approval_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      aggregate_type TEXT NOT NULL,
      aggregate_id TEXT NOT NULL,
      action TEXT NOT NULL CHECK (action IN (
        'CREDIT_APPROVE', 'CLASSIFICATION_APPROVE', 'FUNDING_RELEASE',
        'WRITE_OFF_APPROVE', 'OUTBOX_DISPATCH', 'AUDIT_REVIEW', 'DEED_REVERT',
         'NOVATED_DEED_CREATE', 'NOVATED_DEED_UPDATE', 'NOVATED_PROFILE_UPDATE',
         'NOVATED_SCHEDULE_CREATE', 'NOVATED_SCHEDULE_UPDATE', 'NOVATED_SCHEDULE_DELETE',
         'NOVATED_POOL_REVERSE', 'NOVATED_DEED_SETTLE', 'NOVATED_DEED_LIFECYCLE_RECONCILE'
      )),
      actor_user_id TEXT NOT NULL,
      actor_role TEXT NOT NULL,
      approval_amount_cents INTEGER NOT NULL DEFAULT 0,
      decision TEXT NOT NULL CHECK (decision IN ('APPROVED', 'REJECTED', 'RECORDED')),
      reason TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );

    CREATE TABLE IF NOT EXISTS lease_securitization_pools (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      pool_code TEXT NOT NULL UNIQUE,
      spc_entity_id TEXT NOT NULL DEFAULT '',
      pool_type TEXT NOT NULL DEFAULT 'TERM' CHECK (pool_type IN ('TERM', 'CONDUIT', 'FORWARD_FUNDED')),
      cutoff_date TEXT NOT NULL,
      subordination_pct REAL NOT NULL DEFAULT 10,
      status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'SEALED', 'AMORTIZING', 'CLOSED')),
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );

    CREATE TABLE IF NOT EXISTS novated_packaging_profiles (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      entity_id TEXT NOT NULL DEFAULT 'default',
      ledger_id INTEGER NOT NULL DEFAULT 1,
      employee_name TEXT NOT NULL DEFAULT '',
      employer_name TEXT NOT NULL DEFAULT '',
      provider_name TEXT NOT NULL DEFAULT '',
      account_reference TEXT NOT NULL DEFAULT '',
      pay_frequency TEXT NOT NULL DEFAULT 'FORTNIGHTLY'
        CHECK (pay_frequency IN ('WEEKLY', 'FORTNIGHTLY', 'MONTHLY')),
      pre_tax_admin_fee_cents INTEGER NOT NULL DEFAULT 0 CHECK (pre_tax_admin_fee_cents >= 0),
      opening_packaging_pool_cents INTEGER NOT NULL DEFAULT 0 CHECK (opening_packaging_pool_cents >= 0),
      opening_pool_as_of_date TEXT,
      pool_liability_account_id INTEGER,
      opening_balance_equity_account_id INTEGER,
      opening_journal_entry_id INTEGER,
      opening_pool_migration_status TEXT NOT NULL DEFAULT 'NO_LEGACY_DATA',
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );

    CREATE TABLE IF NOT EXISTS novated_deeds (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      contract_id INTEGER NOT NULL REFERENCES lease_contracts(id) ON DELETE CASCADE,
      profile_id INTEGER REFERENCES novated_packaging_profiles(id) ON DELETE RESTRICT,
      employer_entity_id TEXT NOT NULL DEFAULT '',
      packaging_provider_entity_id TEXT NOT NULL DEFAULT '',
      employee_ref TEXT NOT NULL DEFAULT '',
      deed_start_date TEXT NOT NULL,
      deed_end_date TEXT,
      reversion_date TEXT,
      vehicle_label TEXT NOT NULL DEFAULT '',
      financier_name TEXT NOT NULL DEFAULT '',
      financier_reference TEXT NOT NULL DEFAULT '',
      legacy_contract_ref TEXT NOT NULL DEFAULT '',
      termination_date TEXT,
      fbt_base_cost_cents INTEGER NOT NULL DEFAULT 0,
      fbt_treatment TEXT NOT NULL DEFAULT 'statutory_fraction',
      statutory_rate_bps INTEGER NOT NULL DEFAULT 0,
      annual_ecm_target_cents INTEGER NOT NULL DEFAULT 0,
      monthly_lease_net_cents INTEGER NOT NULL DEFAULT 0,
      monthly_lease_gst_cents INTEGER NOT NULL DEFAULT 0,
      residual_value_inc_gst_cents INTEGER NOT NULL DEFAULT 0,
      residual_value_ex_gst_cents INTEGER NOT NULL DEFAULT 0,
      residual_is_estimated INTEGER NOT NULL DEFAULT 0 CHECK (residual_is_estimated IN (0, 1)),
      ato_minimum_residual_bps INTEGER,
      ato_minimum_residual_ex_gst_cents INTEGER,
      ato_minimum_residual_inc_gst_cents INTEGER,
      midterm_as_of_date TEXT,
      opening_residual_savings_cents INTEGER NOT NULL DEFAULT 0,
      opening_packaging_pool_cents INTEGER NOT NULL DEFAULT 0,
      opening_journal_entry_id INTEGER,
      latest_payout_quote_cents INTEGER,
      latest_payout_quote_date TEXT,
      residual_asset_account_id INTEGER,
      pool_liability_account_id INTEGER,
      settlement_insurer_payout_cents INTEGER,
      settlement_contract_payout_cents INTEGER,
      settlement_pool_refund_cents INTEGER,
      settlement_notes TEXT NOT NULL DEFAULT '',
      legacy_lifecycle_status TEXT NOT NULL DEFAULT '',
      lifecycle_reconciliation_status TEXT NOT NULL DEFAULT 'NOT_REQUIRED'
        CHECK (lifecycle_reconciliation_status IN ('NOT_REQUIRED', 'REVIEW_REQUIRED', 'RECONCILED')),
      lifecycle_reconciled_at TEXT,
      lifecycle_reconciliation_reason TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'REVERTED', 'TERMINATED')),
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );


    CREATE TABLE IF NOT EXISTS employee_vehicle_agreements (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      agreement_id TEXT NOT NULL UNIQUE,
      profile_id INTEGER NOT NULL REFERENCES novated_packaging_profiles(id) ON DELETE RESTRICT,
      deed_id INTEGER NOT NULL UNIQUE REFERENCES novated_deeds(id) ON DELETE RESTRICT,
      legal_wrapper_type TEXT NOT NULL CHECK (legal_wrapper_type IN (
        'NOVATED_DEED', 'FULL_NOVATION', 'SPLIT_FULL_NOVATION',
        'PARTIAL_NOVATION', 'REIMBURSEMENT', 'HEAD_LEASE_SUBLEASE', 'OTHER'
      )),
      jurisdiction TEXT NOT NULL DEFAULT 'AU',
      effective_from TEXT NOT NULL,
      effective_to TEXT,
      commercial_terms_json TEXT NOT NULL DEFAULT '{}',
      created_by TEXT NOT NULL DEFAULT 'system',
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      FOREIGN KEY (deed_id, profile_id) REFERENCES novated_deeds(id, profile_id) ON DELETE RESTRICT
    );
    CREATE TABLE IF NOT EXISTS employee_vehicle_payroll_deduction_events (
      event_id TEXT PRIMARY KEY,
      idempotency_key TEXT NOT NULL UNIQUE,
      payload_hash TEXT NOT NULL,
      schema_version INTEGER NOT NULL CHECK (schema_version = 1),
      source_module TEXT NOT NULL CHECK (source_module = 'entry.pay'),
      entity_id TEXT NOT NULL,
      ledger_id INTEGER NOT NULL CHECK (ledger_id > 0),
      agreement_id TEXT NOT NULL REFERENCES employee_vehicle_agreements(agreement_id) ON DELETE RESTRICT,
      profile_id INTEGER NOT NULL REFERENCES novated_packaging_profiles(id) ON DELETE RESTRICT,
      deed_id INTEGER NOT NULL,
      employee_ref TEXT NOT NULL,
      component_type TEXT NOT NULL CHECK (component_type IN ('NOVATED_PRE_TAX', 'NOVATED_ECM')),
      amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
      currency TEXT NOT NULL CHECK (length(currency) = 3),
      effective_date TEXT NOT NULL,
      pay_date TEXT NOT NULL,
      payroll_run_id TEXT NOT NULL,
      payroll_line_id TEXT NOT NULL,
      payroll_journal_entry_id INTEGER NOT NULL CHECK (payroll_journal_entry_id > 0),
      source_reference TEXT NOT NULL,
      evidence_json TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      received_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      FOREIGN KEY (deed_id, profile_id) REFERENCES novated_deeds(id, profile_id) ON DELETE RESTRICT,
      UNIQUE (entity_id, ledger_id, payroll_run_id, payroll_line_id, agreement_id, component_type, source_reference)
    );
    CREATE INDEX IF NOT EXISTS idx_employee_vehicle_payroll_events_agreement
      ON employee_vehicle_payroll_deduction_events(agreement_id, effective_date, pay_date);
    CREATE INDEX IF NOT EXISTS idx_employee_vehicle_payroll_events_profile
      ON employee_vehicle_payroll_deduction_events(profile_id, ledger_id, pay_date);
    CREATE TRIGGER IF NOT EXISTS trg_employee_vehicle_payroll_event_immutable_update
      BEFORE UPDATE ON employee_vehicle_payroll_deduction_events
      BEGIN SELECT RAISE(ABORT, 'Payroll deduction acknowledgements are immutable.'); END;
    CREATE TRIGGER IF NOT EXISTS trg_employee_vehicle_payroll_event_immutable_delete
      BEFORE DELETE ON employee_vehicle_payroll_deduction_events
      BEGIN SELECT RAISE(ABORT, 'Payroll deduction acknowledgements cannot be deleted.'); END;

    CREATE TABLE IF NOT EXISTS employee_vehicle_provider_remittance_events (
      event_id TEXT PRIMARY KEY,
      idempotency_key TEXT NOT NULL UNIQUE,
      allocation_id TEXT NOT NULL UNIQUE,
      payload_hash TEXT NOT NULL,
      schema_version INTEGER NOT NULL CHECK (schema_version = 1),
      source_module TEXT NOT NULL CHECK (source_module = 'entry.treasury'),
      entity_id TEXT NOT NULL,
      ledger_id INTEGER NOT NULL CHECK (ledger_id > 0),
      payment_id INTEGER NOT NULL CHECK (payment_id > 0),
      books_ledger_event_id INTEGER NOT NULL CHECK (books_ledger_event_id > 0),
      journal_entry_id INTEGER NOT NULL CHECK (journal_entry_id > 0),
      agreement_id TEXT NOT NULL REFERENCES employee_vehicle_agreements(agreement_id) ON DELETE RESTRICT,
      profile_id INTEGER NOT NULL REFERENCES novated_packaging_profiles(id) ON DELETE RESTRICT,
      deed_id INTEGER NOT NULL,
      component_type TEXT NOT NULL CHECK (component_type IN ('LEASE_PAYMENT', 'RUNNING_COST', 'ADMIN_FEE', 'RESIDUAL_PAYOUT', 'INSURANCE', 'OTHER')),
      amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
      currency TEXT NOT NULL CHECK (length(currency) = 3),
      effective_date TEXT NOT NULL,
      provider_name TEXT NOT NULL,
      provider_reference TEXT NOT NULL,
      invoice_reference TEXT NOT NULL,
      source_reference TEXT NOT NULL,
      bank_statement_import_id INTEGER NOT NULL CHECK (bank_statement_import_id > 0),
      bank_statement_line_id INTEGER NOT NULL CHECK (bank_statement_line_id > 0),
      treasury_transaction_id INTEGER NOT NULL CHECK (treasury_transaction_id > 0),
      bank_evidence_digest TEXT NOT NULL CHECK (length(bank_evidence_digest) = 64),
      evidence_json TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      received_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      FOREIGN KEY (deed_id, profile_id) REFERENCES novated_deeds(id, profile_id) ON DELETE RESTRICT,
      UNIQUE (entity_id, ledger_id, allocation_id)
    );
    CREATE INDEX IF NOT EXISTS idx_employee_vehicle_remittance_agreement
      ON employee_vehicle_provider_remittance_events(agreement_id, effective_date, event_id);
    CREATE INDEX IF NOT EXISTS idx_employee_vehicle_remittance_profile
      ON employee_vehicle_provider_remittance_events(profile_id, ledger_id, effective_date);
    CREATE TRIGGER IF NOT EXISTS trg_employee_vehicle_remittance_immutable_update
      BEFORE UPDATE ON employee_vehicle_provider_remittance_events
      BEGIN SELECT RAISE(ABORT, 'Provider remittance acknowledgements are immutable.'); END;
    CREATE TRIGGER IF NOT EXISTS trg_employee_vehicle_remittance_immutable_delete
      BEFORE DELETE ON employee_vehicle_provider_remittance_events
      BEGIN SELECT RAISE(ABORT, 'Provider remittance acknowledgements cannot be deleted.'); END;

    CREATE TABLE IF NOT EXISTS employee_vehicle_provider_remittance_reversals (
      event_id TEXT PRIMARY KEY,
      idempotency_key TEXT NOT NULL UNIQUE,
      reversal_id TEXT NOT NULL UNIQUE,
      original_event_id TEXT NOT NULL REFERENCES employee_vehicle_provider_remittance_events(event_id) ON DELETE RESTRICT,
      original_allocation_id TEXT NOT NULL,
      payload_hash TEXT NOT NULL,
      schema_version INTEGER NOT NULL CHECK (schema_version = 1),
      source_module TEXT NOT NULL CHECK (source_module = 'entry.treasury'),
      entity_id TEXT NOT NULL,
      ledger_id INTEGER NOT NULL CHECK (ledger_id > 0),
      payment_id INTEGER NOT NULL CHECK (payment_id > 0),
      books_ledger_event_id INTEGER NOT NULL CHECK (books_ledger_event_id > 0),
      journal_entry_id INTEGER NOT NULL CHECK (journal_entry_id > 0),
      agreement_id TEXT NOT NULL REFERENCES employee_vehicle_agreements(agreement_id) ON DELETE RESTRICT,
      profile_id INTEGER NOT NULL REFERENCES novated_packaging_profiles(id) ON DELETE RESTRICT,
      deed_id INTEGER NOT NULL,
      component_type TEXT NOT NULL CHECK (component_type IN ('LEASE_PAYMENT', 'RUNNING_COST', 'ADMIN_FEE', 'RESIDUAL_PAYOUT', 'INSURANCE', 'OTHER')),
      amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
      currency TEXT NOT NULL CHECK (length(currency) = 3),
      effective_date TEXT NOT NULL,
      provider_name TEXT NOT NULL,
      provider_reference TEXT NOT NULL,
      invoice_reference TEXT NOT NULL,
      source_reference TEXT NOT NULL,
      bank_statement_import_id INTEGER NOT NULL CHECK (bank_statement_import_id > 0),
      bank_statement_line_id INTEGER NOT NULL CHECK (bank_statement_line_id > 0),
      treasury_transaction_id INTEGER NOT NULL CHECK (treasury_transaction_id > 0),
      bank_evidence_digest TEXT NOT NULL CHECK (length(bank_evidence_digest) = 64),
      reason TEXT NOT NULL,
      evidence_json TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      received_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      FOREIGN KEY (deed_id, profile_id) REFERENCES novated_deeds(id, profile_id) ON DELETE RESTRICT
    );
    CREATE INDEX IF NOT EXISTS idx_employee_vehicle_remittance_reversals_original
      ON employee_vehicle_provider_remittance_reversals(original_allocation_id, effective_date, event_id);
    CREATE TRIGGER IF NOT EXISTS trg_employee_vehicle_remittance_reversal_immutable_update
      BEFORE UPDATE ON employee_vehicle_provider_remittance_reversals
      BEGIN SELECT RAISE(ABORT, 'Provider remittance reversals are immutable.'); END;
    CREATE TRIGGER IF NOT EXISTS trg_employee_vehicle_remittance_reversal_immutable_delete
      BEFORE DELETE ON employee_vehicle_provider_remittance_reversals
      BEGIN SELECT RAISE(ABORT, 'Provider remittance reversals cannot be deleted.'); END;

    CREATE TABLE IF NOT EXISTS employee_vehicle_accounting_assessments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      agreement_id TEXT NOT NULL REFERENCES employee_vehicle_agreements(agreement_id) ON DELETE RESTRICT,
      version INTEGER NOT NULL CHECK (version > 0),
      classification TEXT NOT NULL CHECK (classification IN ('CONDUIT_PAYROLL_ONLY', 'EMPLOYER_LESSEE', 'HEAD_LEASE_AND_SUBLEASE')),
      framework TEXT NOT NULL,
      jurisdiction TEXT NOT NULL,
      directs_use_party TEXT NOT NULL,
      economic_benefits_party TEXT NOT NULL,
      residual_risk_bearer TEXT NOT NULL,
      termination_risk_bearer TEXT NOT NULL,
      exit_obligations TEXT NOT NULL,
      rationale TEXT NOT NULL,
      evidence_json TEXT NOT NULL,
      assessor_user_id TEXT NOT NULL,
      effective_from TEXT NOT NULL,
      supersedes_assessment_id INTEGER REFERENCES employee_vehicle_accounting_assessments(id) ON DELETE RESTRICT,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      UNIQUE (agreement_id, version)
    );
    CREATE TABLE IF NOT EXISTS employee_vehicle_assessment_approvals (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      assessment_id INTEGER NOT NULL UNIQUE REFERENCES employee_vehicle_accounting_assessments(id) ON DELETE RESTRICT,
      approver_user_id TEXT NOT NULL,
      decision TEXT NOT NULL CHECK (decision IN ('APPROVED', 'REJECTED')),
      rationale TEXT NOT NULL,
      decided_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );
    CREATE TRIGGER IF NOT EXISTS trg_employee_vehicle_agreement_immutable_update
      BEFORE UPDATE ON employee_vehicle_agreements
      BEGIN SELECT RAISE(ABORT, 'Employee-vehicle agreements are immutable; create a successor agreement.'); END;
    CREATE TRIGGER IF NOT EXISTS trg_employee_vehicle_agreement_immutable_delete
      BEFORE DELETE ON employee_vehicle_agreements
      BEGIN SELECT RAISE(ABORT, 'Employee-vehicle agreements cannot be deleted.'); END;
    CREATE TABLE IF NOT EXISTS employee_vehicle_agreement_successions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      transition_id TEXT NOT NULL UNIQUE,
      predecessor_agreement_id TEXT NOT NULL REFERENCES employee_vehicle_agreements(agreement_id) ON DELETE RESTRICT,
      successor_agreement_id TEXT NOT NULL UNIQUE REFERENCES employee_vehicle_agreements(agreement_id) ON DELETE RESTRICT,
      transition_type TEXT NOT NULL CHECK (transition_type IN (
        'LEGAL_WRAPPER_CHANGE', 'ACCOUNTING_RECLASSIFICATION', 'CONTRACTUAL_VARIATION',
        'EMPLOYER_CHANGE', 'TERMINATION', 'OTHER'
      )),
      accounting_consequence TEXT NOT NULL CHECK (accounting_consequence IN (
        'COMMENCEMENT', 'MODIFICATION', 'TERMINATION', 'CONTINUATION', 'NO_GL_ENTRY'
      )),
      effective_date TEXT NOT NULL,
      rationale TEXT NOT NULL,
      evidence_json TEXT NOT NULL,
      proposed_by TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      CHECK (predecessor_agreement_id <> successor_agreement_id)
    );
    CREATE INDEX IF NOT EXISTS idx_employee_vehicle_successions_predecessor
      ON employee_vehicle_agreement_successions(predecessor_agreement_id, effective_date);
    CREATE TABLE IF NOT EXISTS employee_vehicle_agreement_succession_decisions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      succession_id INTEGER NOT NULL UNIQUE REFERENCES employee_vehicle_agreement_successions(id) ON DELETE RESTRICT,
      approver_user_id TEXT NOT NULL,
      decision TEXT NOT NULL CHECK (decision IN ('APPROVED', 'REJECTED')),
      rationale TEXT NOT NULL,
      decided_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );
    CREATE TRIGGER IF NOT EXISTS trg_employee_vehicle_succession_independent_approval
      BEFORE INSERT ON employee_vehicle_agreement_succession_decisions
      WHEN NEW.approver_user_id = (
        SELECT proposed_by FROM employee_vehicle_agreement_successions WHERE id = NEW.succession_id
      )
      BEGIN SELECT RAISE(ABORT, 'Agreement successor requires an independent approver.'); END;
    CREATE TRIGGER IF NOT EXISTS trg_employee_vehicle_succession_immutable_update
      BEFORE UPDATE ON employee_vehicle_agreement_successions
      BEGIN SELECT RAISE(ABORT, 'Agreement succession records are immutable.'); END;
    CREATE TRIGGER IF NOT EXISTS trg_employee_vehicle_succession_immutable_delete
      BEFORE DELETE ON employee_vehicle_agreement_successions
      BEGIN SELECT RAISE(ABORT, 'Agreement succession records cannot be deleted.'); END;
    CREATE TRIGGER IF NOT EXISTS trg_employee_vehicle_succession_decision_immutable_update
      BEFORE UPDATE ON employee_vehicle_agreement_succession_decisions
      BEGIN SELECT RAISE(ABORT, 'Agreement succession decisions are immutable.'); END;
    CREATE TRIGGER IF NOT EXISTS trg_employee_vehicle_succession_decision_immutable_delete
      BEFORE DELETE ON employee_vehicle_agreement_succession_decisions
      BEGIN SELECT RAISE(ABORT, 'Agreement succession decisions cannot be deleted.'); END;

    CREATE INDEX IF NOT EXISTS idx_employee_vehicle_assessments_agreement
      ON employee_vehicle_accounting_assessments(agreement_id, version DESC);
    CREATE TRIGGER IF NOT EXISTS trg_employee_vehicle_assessment_approval_independent
      BEFORE INSERT ON employee_vehicle_assessment_approvals
      WHEN NEW.approver_user_id = (SELECT assessor_user_id FROM employee_vehicle_accounting_assessments WHERE id = NEW.assessment_id)
      BEGIN SELECT RAISE(ABORT, 'Accounting assessment requires an independent approver.'); END;
    CREATE TRIGGER IF NOT EXISTS trg_employee_vehicle_assessment_immutable_update
      BEFORE UPDATE ON employee_vehicle_accounting_assessments
      BEGIN SELECT RAISE(ABORT, 'Accounting assessments are immutable; create a successor assessment.'); END;
    CREATE TRIGGER IF NOT EXISTS trg_employee_vehicle_assessment_immutable_delete
      BEFORE DELETE ON employee_vehicle_accounting_assessments
      BEGIN SELECT RAISE(ABORT, 'Accounting assessments are immutable and cannot be deleted.'); END;
    CREATE TRIGGER IF NOT EXISTS trg_employee_vehicle_assessment_approval_immutable_update
      BEFORE UPDATE ON employee_vehicle_assessment_approvals
      BEGIN SELECT RAISE(ABORT, 'Assessment decisions are immutable; create a successor assessment.'); END;
    CREATE TRIGGER IF NOT EXISTS trg_employee_vehicle_assessment_approval_immutable_delete
      BEFORE DELETE ON employee_vehicle_assessment_approvals
      BEGIN SELECT RAISE(ABORT, 'Assessment decisions are immutable and cannot be deleted.'); END;

    CREATE TABLE IF NOT EXISTS packaging_deduction_schedules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      profile_id INTEGER NOT NULL REFERENCES novated_packaging_profiles(id) ON DELETE CASCADE,
      deed_id INTEGER,
      component_type TEXT NOT NULL DEFAULT 'legacy_combined',
      tax_type TEXT NOT NULL DEFAULT 'mixed' CHECK (tax_type IN ('pre_tax', 'post_tax', 'mixed')),
      amount_per_pay_cents INTEGER NOT NULL DEFAULT 0 CHECK (amount_per_pay_cents >= 0),
      effective_from TEXT NOT NULL,
      effective_to TEXT,
      pay_frequency TEXT NOT NULL DEFAULT 'FORTNIGHTLY' CHECK (pay_frequency IN ('WEEKLY', 'FORTNIGHTLY', 'MONTHLY')),
      pre_tax_amount_cents INTEGER NOT NULL DEFAULT 0,
      post_tax_ecm_amount_cents INTEGER NOT NULL DEFAULT 0,
      fbt_method TEXT NOT NULL DEFAULT 'ECM_STATUTORY' CHECK (fbt_method IN ('ECM_STATUTORY', 'EV_FBT_EXEMPT', 'OPERATING_COST')),
      gst_credit_eligible INTEGER NOT NULL DEFAULT 1 CHECK (gst_credit_eligible IN (0, 1)),
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      FOREIGN KEY (deed_id, profile_id) REFERENCES novated_deeds(id, profile_id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS packaging_pool_transactions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      profile_id INTEGER NOT NULL REFERENCES novated_packaging_profiles(id) ON DELETE CASCADE,
      deed_id INTEGER,
      tx_date TEXT NOT NULL,
      tx_type TEXT NOT NULL CHECK (tx_type IN (
        'DEDUCTION_INFLOW', 'FINANCE_PAYMENT', 'FUEL', 'REGO', 'INSURANCE',
        'SERVICING', 'TYRES', 'ADMIN_FEE', 'REFUND'
      )),
      source_event_type TEXT NOT NULL DEFAULT '',
      gross_amount_cents INTEGER NOT NULL DEFAULT 0,
      gst_amount_cents INTEGER NOT NULL DEFAULT 0,
      net_amount_cents INTEGER NOT NULL DEFAULT 0,
      pre_tax_amount_cents INTEGER NOT NULL DEFAULT 0,
      post_tax_amount_cents INTEGER NOT NULL DEFAULT 0,
      running_pool_balance_cents INTEGER NOT NULL DEFAULT 0,
      journal_entry_id INTEGER,
      memo TEXT NOT NULL DEFAULT '',
      external_ref TEXT NOT NULL DEFAULT '',
      correction_of_transaction_id INTEGER REFERENCES packaging_pool_transactions(id) ON DELETE RESTRICT,
      correction_reason TEXT NOT NULL DEFAULT '',
      corrected_by TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      FOREIGN KEY (deed_id, profile_id) REFERENCES novated_deeds(id, profile_id) ON DELETE CASCADE
    );
  `);

  // Extend the durable approval log action vocabulary without dropping existing audit evidence.
  const approvalLogSql = String(db.prepare(
    "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'lease_approval_logs'"
  ).get()?.sql || '');
  if (!approvalLogSql.includes('NOVATED_DEED_LIFECYCLE_RECONCILE')) {
    db.exec(`
      CREATE TABLE lease_approval_logs_profile_upgrade (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        aggregate_type TEXT NOT NULL,
        aggregate_id TEXT NOT NULL,
        action TEXT NOT NULL CHECK (action IN (
          'CREDIT_APPROVE', 'CLASSIFICATION_APPROVE', 'FUNDING_RELEASE',
          'WRITE_OFF_APPROVE', 'OUTBOX_DISPATCH', 'AUDIT_REVIEW', 'DEED_REVERT',
          'NOVATED_DEED_CREATE', 'NOVATED_DEED_UPDATE', 'NOVATED_PROFILE_UPDATE',
          'NOVATED_SCHEDULE_CREATE', 'NOVATED_SCHEDULE_UPDATE', 'NOVATED_SCHEDULE_DELETE',
          'NOVATED_POOL_REVERSE', 'NOVATED_DEED_SETTLE', 'NOVATED_DEED_LIFECYCLE_RECONCILE'
        )),
        actor_user_id TEXT NOT NULL,
        actor_role TEXT NOT NULL,
        approval_amount_cents INTEGER NOT NULL DEFAULT 0,
        decision TEXT NOT NULL CHECK (decision IN ('APPROVED', 'REJECTED', 'RECORDED')),
        reason TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
      );
      INSERT INTO lease_approval_logs_profile_upgrade
        (id, aggregate_type, aggregate_id, action, actor_user_id, actor_role,
         approval_amount_cents, decision, reason, created_at)
      SELECT id, aggregate_type, aggregate_id, action, actor_user_id, actor_role,
             approval_amount_cents, decision, reason, created_at
        FROM lease_approval_logs;
      DROP TABLE lease_approval_logs;
      ALTER TABLE lease_approval_logs_profile_upgrade RENAME TO lease_approval_logs;
    `);
  }

  // Canonical packaging profiles: upgrade pre-profile databases without losing deed-owned rows.
  const deedCols = new Set(db.prepare('PRAGMA table_info(novated_deeds)').all().map((c) => c.name));
  if (!deedCols.has('profile_id')) {
    db.exec('ALTER TABLE novated_deeds ADD COLUMN profile_id INTEGER REFERENCES novated_packaging_profiles(id) ON DELETE RESTRICT;');
  }

  const currentDeedCols = new Set(db.prepare('PRAGMA table_info(novated_deeds)').all().map((c) => c.name));
  if (!currentDeedCols.has('financier_reference')) db.exec("ALTER TABLE novated_deeds ADD COLUMN financier_reference TEXT NOT NULL DEFAULT '';");
  const profileCols = new Set(db.prepare('PRAGMA table_info(novated_packaging_profiles)').all().map((c) => c.name));
  const profileAdditions = [
    ['opening_packaging_pool_cents', 'INTEGER NOT NULL DEFAULT 0'],
    ['opening_pool_as_of_date', 'TEXT DEFAULT NULL'],
    ['pool_liability_account_id', 'INTEGER DEFAULT NULL'],
    ['pool_asset_account_id', 'INTEGER DEFAULT NULL'],
    ['pool_account_migration_status', "TEXT NOT NULL DEFAULT 'NOT_REVIEWED'"],
    ['opening_balance_equity_account_id', 'INTEGER DEFAULT NULL'],
    ['opening_journal_entry_id', 'INTEGER DEFAULT NULL'],
    ['opening_pool_migration_status', "TEXT NOT NULL DEFAULT 'NOT_REVIEWED'"],
    ['opening_balance_version', 'INTEGER NOT NULL DEFAULT 0'],
    ['opening_outbox_event_id', 'INTEGER DEFAULT NULL'],
    ['opening_reversal_outbox_event_id', 'INTEGER DEFAULT NULL'],
    ['opening_reversal_reason', "TEXT NOT NULL DEFAULT ''"],
  ];
  for (const [column, definition] of profileAdditions) {
    if (!profileCols.has(column)) {
      db.exec('ALTER TABLE novated_packaging_profiles ADD COLUMN ' + column + ' ' + definition + ';');
    }
  }

  // Older canonical profiles used the misleading pool_liability_account_id name.
  // Preserve those selections for review; do not silently promote them to an asset
  // account because their ledger type/role must be verified in Books.
  db.exec(`
    UPDATE novated_packaging_profiles
       SET pool_account_migration_status = CASE
         WHEN pool_liability_account_id IS NOT NULL THEN 'REVIEW_REQUIRED'
         ELSE 'NO_LEGACY_DATA'
       END
     WHERE pool_account_migration_status = 'NOT_REVIEWED';
  `);

  const deedAdditions = [
    ['vehicle_label', "TEXT NOT NULL DEFAULT ''"],
    ['financier_name', "TEXT NOT NULL DEFAULT ''"],
    ['legacy_contract_ref', "TEXT NOT NULL DEFAULT ''"],
    ['termination_date', 'TEXT DEFAULT NULL'],
    ['fbt_base_cost_cents', 'INTEGER NOT NULL DEFAULT 0'],
    ['fbt_treatment', "TEXT NOT NULL DEFAULT 'statutory_fraction'"],
    ['statutory_rate_bps', 'INTEGER NOT NULL DEFAULT 0'],
    ['annual_ecm_target_cents', 'INTEGER NOT NULL DEFAULT 0'],
    ['monthly_lease_net_cents', 'INTEGER NOT NULL DEFAULT 0'],
    ['monthly_lease_gst_cents', 'INTEGER NOT NULL DEFAULT 0'],
    ['residual_value_ex_gst_cents', 'INTEGER NOT NULL DEFAULT 0'],
    ['residual_is_estimated', 'INTEGER NOT NULL DEFAULT 0'],
    ['ato_minimum_residual_bps', 'INTEGER DEFAULT NULL'],
    ['ato_minimum_residual_ex_gst_cents', 'INTEGER DEFAULT NULL'],
    ['ato_minimum_residual_inc_gst_cents', 'INTEGER DEFAULT NULL'],
    ['midterm_as_of_date', 'TEXT DEFAULT NULL'],
    ['opening_residual_savings_cents', 'INTEGER NOT NULL DEFAULT 0'],
    ['opening_packaging_pool_cents', 'INTEGER NOT NULL DEFAULT 0'],
    ['opening_journal_entry_id', 'INTEGER DEFAULT NULL'],
    ['latest_payout_quote_cents', 'INTEGER DEFAULT NULL'],
    ['latest_payout_quote_date', 'TEXT DEFAULT NULL'],
    ['residual_asset_account_id', 'INTEGER DEFAULT NULL'],
    ['pool_liability_account_id', 'INTEGER DEFAULT NULL'],
    ['settlement_insurer_payout_cents', 'INTEGER DEFAULT NULL'],
    ['settlement_contract_payout_cents', 'INTEGER DEFAULT NULL'],
    ['settlement_pool_refund_cents', 'INTEGER DEFAULT NULL'],
    ['settlement_notes', "TEXT NOT NULL DEFAULT ''"],
    ['settlement_status', 'TEXT DEFAULT NULL'],
    ['settlement_idempotency_key', 'TEXT DEFAULT NULL'],
    ['settlement_pool_transaction_id', 'INTEGER DEFAULT NULL'],
    ['settlement_outbox_event_id', 'INTEGER DEFAULT NULL'],
  ];
  for (const [column, definition] of deedAdditions) {
    if (!deedCols.has(column)) db.exec('ALTER TABLE novated_deeds ADD COLUMN ' + column + ' ' + definition + ';');
  }

  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_novated_deeds_settlement_idempotency
      ON novated_deeds(profile_id, settlement_idempotency_key)
      WHERE settlement_idempotency_key IS NOT NULL AND settlement_idempotency_key <> '';
  `);

  // The packaging pool is profile-wide. Migrate only unambiguous legacy deed
  // values; preserve ambiguous source rows for explicit operator reconciliation.
  const pendingPoolMigrations = db.prepare(
    "SELECT id FROM novated_packaging_profiles WHERE opening_pool_migration_status = 'NOT_REVIEWED' ORDER BY id"
  ).all();
  for (const { id: profileId } of pendingPoolMigrations) {
    const legacyRows = db.prepare(
      'SELECT id, opening_packaging_pool_cents, pool_liability_account_id, midterm_as_of_date ' +
      'FROM novated_deeds WHERE profile_id = ? ORDER BY id'
    ).all(profileId);
    const nonZeroRows = legacyRows.filter((row) => Number(row.opening_packaging_pool_cents || 0) > 0);
    const accountIds = [...new Set(legacyRows.map((row) => row.pool_liability_account_id)
      .filter((value) => value !== null && value !== undefined).map(Number))];
    const openingDates = [...new Set(nonZeroRows.map((row) => row.midterm_as_of_date)
      .filter((value) => value !== null && value !== undefined && value !== ''))];
    const ambiguous = nonZeroRows.length > 1 || accountIds.length > 1 || openingDates.length > 1;
    if (ambiguous) {
      db.prepare(
        "UPDATE novated_packaging_profiles SET opening_pool_migration_status = 'REVIEW_REQUIRED' WHERE id = ?"
      ).run(profileId);
      continue;
    }
    const source = nonZeroRows[0] || null;
    db.prepare(
      "UPDATE novated_packaging_profiles SET opening_packaging_pool_cents = ?, opening_pool_as_of_date = ?, " +
      "pool_liability_account_id = ?, opening_pool_migration_status = ? WHERE id = ?"
    ).run(
      Number(source?.opening_packaging_pool_cents || 0),
      source?.midterm_as_of_date || null,
      accountIds[0] ?? null,
      (nonZeroRows.length || accountIds.length) ? 'MIGRATED' : 'NO_LEGACY_DATA',
      profileId
    );
  }

  // Deed-to-profile migration above may have populated the legacy account column
  // after the first review-status pass. Require explicit re-selection as an asset.
  db.prepare(
    "UPDATE novated_packaging_profiles SET pool_account_migration_status = 'REVIEW_REQUIRED' " +
    "WHERE pool_asset_account_id IS NULL AND pool_liability_account_id IS NOT NULL AND pool_account_migration_status = 'NO_LEGACY_DATA'"
  ).run();

  db.exec(`
    CREATE TABLE IF NOT EXISTS novated_migration_map (
      source_key TEXT NOT NULL,
      source_table TEXT NOT NULL,
      source_row_id INTEGER NOT NULL,
      target_table TEXT NOT NULL,
      target_row_id INTEGER NOT NULL,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      PRIMARY KEY (source_key, source_table, source_row_id),
      UNIQUE (source_key, target_table, target_row_id)
    );
    CREATE INDEX IF NOT EXISTS idx_novated_migration_target
      ON novated_migration_map(target_table, target_row_id);
  `);

  // The composite child foreign keys are checked as soon as existing deeds are updated.
  // Install the referenced unique parent key before assigning profile IDs.
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_novated_deeds_id_profile ON novated_deeds(id, profile_id);');

  // Existing canonical databases did not retain the legacy account aggregate. The safe
  // compatibility baseline is one profile per existing deed; never guess multi-deed groups.
  const unprofiledDeeds = db.prepare(
    `SELECT d.id, d.employer_entity_id, d.packaging_provider_entity_id, d.employee_ref,
            c.entity_id, c.ledger_id
       FROM novated_deeds d
       JOIN lease_contracts c ON c.id = d.contract_id
      WHERE d.profile_id IS NULL
      ORDER BY d.id`
  ).all();
  const insertProfile = db.prepare(
    `INSERT INTO novated_packaging_profiles
       (entity_id, ledger_id, employee_name, employer_name, provider_name)
     VALUES (?, ?, ?, ?, ?)`
  );
  const assignProfile = db.prepare('UPDATE novated_deeds SET profile_id = ? WHERE id = ?');
  for (const deed of unprofiledDeeds) {
    const info = insertProfile.run(
      String(deed.entity_id || 'default'),
      Number(deed.ledger_id || 1),
      String(deed.employee_ref || ''),
      String(deed.employer_entity_id || ''),
      String(deed.packaging_provider_entity_id || '')
    );
    assignProfile.run(Number(info.lastInsertRowid), Number(deed.id));
  }

  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_novated_deeds_id_profile
      ON novated_deeds(id, profile_id);
    CREATE INDEX IF NOT EXISTS idx_novated_profiles_scope
      ON novated_packaging_profiles(entity_id, ledger_id, id);
    CREATE INDEX IF NOT EXISTS idx_novated_deeds_profile
      ON novated_deeds(profile_id, id);
  `);

  // Rebuild the old deed-only child tables. Copy every existing amount and running
  // balance exactly; the one-profile-per-deed baseline preserves their old scope.
  const scheduleInfo = db.prepare('PRAGMA table_info(packaging_deduction_schedules)').all();
  const scheduleCols = new Set(scheduleInfo.map((c) => c.name));
  const scheduleDeed = scheduleInfo.find((c) => c.name === 'deed_id');
  if (!scheduleCols.has('profile_id') || Number(scheduleDeed?.notnull) === 1) {
    const orphanSchedules = Number(db.prepare(
      'SELECT COUNT(*) AS c FROM packaging_deduction_schedules s LEFT JOIN novated_deeds d ON d.id = s.deed_id WHERE d.id IS NULL'
    ).get().c);
    if (orphanSchedules > 0) {
      throw new Error('Cannot upgrade Novated schedules: ' + orphanSchedules + ' rows reference missing deeds.');
    }
    db.exec('DROP TABLE IF EXISTS packaging_deduction_schedules_profile_upgrade;');
    db.exec(`
      CREATE TABLE packaging_deduction_schedules_profile_upgrade (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        profile_id INTEGER NOT NULL REFERENCES novated_packaging_profiles(id) ON DELETE CASCADE,
        deed_id INTEGER,
        component_type TEXT NOT NULL DEFAULT 'legacy_combined',
        tax_type TEXT NOT NULL DEFAULT 'mixed' CHECK (tax_type IN ('pre_tax', 'post_tax', 'mixed')),
        amount_per_pay_cents INTEGER NOT NULL DEFAULT 0 CHECK (amount_per_pay_cents >= 0),
        effective_from TEXT NOT NULL,
        effective_to TEXT,
        pay_frequency TEXT NOT NULL DEFAULT 'FORTNIGHTLY' CHECK (pay_frequency IN ('WEEKLY', 'FORTNIGHTLY', 'MONTHLY')),
        pre_tax_amount_cents INTEGER NOT NULL DEFAULT 0,
        post_tax_ecm_amount_cents INTEGER NOT NULL DEFAULT 0,
        fbt_method TEXT NOT NULL DEFAULT 'ECM_STATUTORY' CHECK (fbt_method IN ('ECM_STATUTORY', 'EV_FBT_EXEMPT', 'OPERATING_COST')),
        gst_credit_eligible INTEGER NOT NULL DEFAULT 1 CHECK (gst_credit_eligible IN (0, 1)),
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        FOREIGN KEY (deed_id, profile_id) REFERENCES novated_deeds(id, profile_id) ON DELETE CASCADE
      );
    `);
    db.exec(`
      INSERT INTO packaging_deduction_schedules_profile_upgrade
        (id, profile_id, deed_id, component_type, tax_type, amount_per_pay_cents,
         effective_from, effective_to, pay_frequency, pre_tax_amount_cents,
         post_tax_ecm_amount_cents, fbt_method, gst_credit_eligible, created_at)
      SELECT s.id, d.profile_id, s.deed_id, 'legacy_combined', 'mixed',
             s.pre_tax_amount_cents + s.post_tax_ecm_amount_cents,
             s.effective_from, s.effective_to, s.pay_frequency,
             s.pre_tax_amount_cents, s.post_tax_ecm_amount_cents,
             s.fbt_method, s.gst_credit_eligible, s.created_at
        FROM packaging_deduction_schedules s
        JOIN novated_deeds d ON d.id = s.deed_id;
      DROP TABLE packaging_deduction_schedules;
      ALTER TABLE packaging_deduction_schedules_profile_upgrade RENAME TO packaging_deduction_schedules;
    `);
  }

  const txInfo = db.prepare('PRAGMA table_info(packaging_pool_transactions)').all();
  const txCols = new Set(txInfo.map((c) => c.name));
  const txDeed = txInfo.find((c) => c.name === 'deed_id');
  if (!txCols.has('profile_id') || Number(txDeed?.notnull) === 1) {
    const orphanTransactions = Number(db.prepare(
      'SELECT COUNT(*) AS c FROM packaging_pool_transactions t LEFT JOIN novated_deeds d ON d.id = t.deed_id WHERE d.id IS NULL'
    ).get().c);
    if (orphanTransactions > 0) {
      throw new Error('Cannot upgrade Novated pool transactions: ' + orphanTransactions + ' rows reference missing deeds.');
    }
    db.exec('DROP TABLE IF EXISTS packaging_pool_transactions_profile_upgrade;');
    db.exec(`
      CREATE TABLE packaging_pool_transactions_profile_upgrade (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        profile_id INTEGER NOT NULL REFERENCES novated_packaging_profiles(id) ON DELETE CASCADE,
        deed_id INTEGER,
        tx_date TEXT NOT NULL,
        tx_type TEXT NOT NULL CHECK (tx_type IN (
          'DEDUCTION_INFLOW', 'FINANCE_PAYMENT', 'FUEL', 'REGO', 'INSURANCE',
          'SERVICING', 'TYRES', 'ADMIN_FEE', 'REFUND'
        )),
        source_event_type TEXT NOT NULL DEFAULT '',
        gross_amount_cents INTEGER NOT NULL DEFAULT 0,
        gst_amount_cents INTEGER NOT NULL DEFAULT 0,
        net_amount_cents INTEGER NOT NULL DEFAULT 0,
        pre_tax_amount_cents INTEGER NOT NULL DEFAULT 0,
        post_tax_amount_cents INTEGER NOT NULL DEFAULT 0,
        running_pool_balance_cents INTEGER NOT NULL DEFAULT 0,
        journal_entry_id INTEGER,
        memo TEXT NOT NULL DEFAULT '',
        external_ref TEXT NOT NULL DEFAULT '',
        correction_of_transaction_id INTEGER REFERENCES packaging_pool_transactions_profile_upgrade(id) ON DELETE RESTRICT,
        correction_reason TEXT NOT NULL DEFAULT '',
        corrected_by TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        FOREIGN KEY (deed_id, profile_id) REFERENCES novated_deeds(id, profile_id) ON DELETE CASCADE
      );
    `);
    db.exec(`
      INSERT INTO packaging_pool_transactions_profile_upgrade
        (id, profile_id, deed_id, tx_date, tx_type, source_event_type,
         gross_amount_cents, gst_amount_cents, net_amount_cents,
         running_pool_balance_cents, external_ref, memo, created_at)
      SELECT t.id, d.profile_id, t.deed_id, t.tx_date, t.tx_type, t.tx_type,
             t.gross_amount_cents, t.gst_amount_cents, t.net_amount_cents,
             t.running_pool_balance_cents, t.external_ref, t.external_ref, t.created_at
        FROM packaging_pool_transactions t
        JOIN novated_deeds d ON d.id = t.deed_id;
      DROP TABLE packaging_pool_transactions;
      ALTER TABLE packaging_pool_transactions_profile_upgrade RENAME TO packaging_pool_transactions;
    `);
  }

  // Triggers close SQLite's nullable-ALTER limitation and enforce profile ownership
  // for deed writes and both optional-deed child relationships.
  db.exec(`
    CREATE TRIGGER IF NOT EXISTS trg_novated_deeds_profile_required_insert
    BEFORE INSERT ON novated_deeds
    WHEN NEW.profile_id IS NULL OR NOT EXISTS (
      SELECT 1 FROM novated_packaging_profiles p
       JOIN lease_contracts c ON c.id = NEW.contract_id
       WHERE p.id = NEW.profile_id AND p.entity_id = c.entity_id AND p.ledger_id = c.ledger_id
    )
    BEGIN SELECT RAISE(ABORT, 'NOVATED_PROFILE_SCOPE_MISMATCH'); END;

    CREATE TRIGGER IF NOT EXISTS trg_novated_deeds_profile_required_update
    BEFORE UPDATE OF profile_id, contract_id ON novated_deeds
    WHEN NEW.profile_id IS NULL OR NOT EXISTS (
      SELECT 1 FROM novated_packaging_profiles p
       JOIN lease_contracts c ON c.id = NEW.contract_id
       WHERE p.id = NEW.profile_id AND p.entity_id = c.entity_id AND p.ledger_id = c.ledger_id
    )
    BEGIN SELECT RAISE(ABORT, 'NOVATED_PROFILE_SCOPE_MISMATCH'); END;

    CREATE TRIGGER IF NOT EXISTS trg_novated_profiles_scope_immutable
    BEFORE UPDATE OF entity_id, ledger_id ON novated_packaging_profiles
    WHEN EXISTS (SELECT 1 FROM novated_deeds d WHERE d.profile_id = OLD.id)
    BEGIN SELECT RAISE(ABORT, 'NOVATED_PROFILE_SCOPE_IMMUTABLE'); END;
  `);

  const currentTxCols = new Set(db.prepare('PRAGMA table_info(packaging_pool_transactions)').all().map((c) => c.name));
  if (!currentTxCols.has('correction_of_transaction_id')) {
    db.exec('ALTER TABLE packaging_pool_transactions ADD COLUMN correction_of_transaction_id INTEGER REFERENCES packaging_pool_transactions(id) ON DELETE RESTRICT;');
  }
  if (!currentTxCols.has('correction_reason')) {
    db.exec("ALTER TABLE packaging_pool_transactions ADD COLUMN correction_reason TEXT NOT NULL DEFAULT ''; ");
  }
  if (!currentTxCols.has('corrected_by')) {
    db.exec("ALTER TABLE packaging_pool_transactions ADD COLUMN corrected_by TEXT NOT NULL DEFAULT ''; ");
  }
  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_packaging_pool_single_correction
      ON packaging_pool_transactions(correction_of_transaction_id)
      WHERE correction_of_transaction_id IS NOT NULL;
  `);

  const scheduleForeignKeyViolations = db.prepare('PRAGMA foreign_key_check(packaging_deduction_schedules)').all();
  const poolForeignKeyViolations = db.prepare('PRAGMA foreign_key_check(packaging_pool_transactions)').all();
  if (scheduleForeignKeyViolations.length || poolForeignKeyViolations.length) {
    throw new Error('Novated profile migration left invalid schedule or pool deed/profile relationships.');
  }

  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_packaging_schedules_profile_effective
      ON packaging_deduction_schedules(profile_id, effective_from, effective_to, id);
    CREATE INDEX IF NOT EXISTS idx_packaging_pool_profile_date
      ON packaging_pool_transactions(profile_id, tx_date, id);
    CREATE INDEX IF NOT EXISTS idx_packaging_pool_deed_date
      ON packaging_pool_transactions(deed_id, tx_date, id);
  `);

  // Additive columns on lease_contracts for existing databases
  const lcCols = new Set(db.prepare('PRAGMA table_info(lease_contracts)').all().map((c) => c.name));
  if (!lcCols.has('structure_type')) {
    db.exec("ALTER TABLE lease_contracts ADD COLUMN structure_type TEXT NOT NULL DEFAULT 'TRUE_DIRECT';");
  }
  if (!lcCols.has('arrangement_type')) {
    db.exec("ALTER TABLE lease_contracts ADD COLUMN arrangement_type TEXT NOT NULL DEFAULT 'STANDARD';");
  }
  if (!lcCols.has('accounting_standard')) {
    db.exec("ALTER TABLE lease_contracts ADD COLUMN accounting_standard TEXT NOT NULL DEFAULT 'AASB16_IFRS16';");
  }
  if (!lcCols.has('governing_law')) {
    db.exec("ALTER TABLE lease_contracts ADD COLUMN governing_law TEXT NOT NULL DEFAULT 'AU';");
  }
  if (!lcCols.has('hell_or_high_water')) {
    db.exec('ALTER TABLE lease_contracts ADD COLUMN hell_or_high_water INTEGER NOT NULL DEFAULT 1;');
  }
  if (!lcCols.has('created_by')) {
    db.exec("ALTER TABLE lease_contracts ADD COLUMN created_by TEXT NOT NULL DEFAULT 'system';");
  }
  if (!lcCols.has('book_mode')) {
    db.exec("ALTER TABLE lease_contracts ADD COLUMN book_mode TEXT NOT NULL DEFAULT 'COMMERCIAL';");
  }
  if (!lcCols.has('periodic_payment_cents')) {
    db.exec('ALTER TABLE lease_contracts ADD COLUMN periodic_payment_cents INTEGER NOT NULL DEFAULT 0;');
  }
  if (!lcCols.has('payment_frequency')) {
    db.exec("ALTER TABLE lease_contracts ADD COLUMN payment_frequency TEXT NOT NULL DEFAULT 'monthly';");
  }
  if (!lcCols.has('annual_rate_bps')) {
    db.exec('ALTER TABLE lease_contracts ADD COLUMN annual_rate_bps INTEGER NOT NULL DEFAULT 0;');
  }
  if (!lcCols.has('principal_cents')) {
    db.exec('ALTER TABLE lease_contracts ADD COLUMN principal_cents INTEGER NOT NULL DEFAULT 0;');
  }
  if (!lcCols.has('tax_treatment')) {
    db.exec("ALTER TABLE lease_contracts ADD COLUMN tax_treatment TEXT NOT NULL DEFAULT 'NONE';");
  }
  if (!lcCols.has('debit_account_id')) {
    db.exec('ALTER TABLE lease_contracts ADD COLUMN debit_account_id INTEGER DEFAULT NULL;');
  }
  if (!lcCols.has('credit_account_id')) {
    db.exec('ALTER TABLE lease_contracts ADD COLUMN credit_account_id INTEGER DEFAULT NULL;');
  }

  const obCols = new Set(db.prepare('PRAGMA table_info(outbox_events)').all().map((c) => c.name));
  const outboxMigrations = [
    ['ledger_event_id', 'INTEGER DEFAULT NULL'],
    ['reversed_by_outbox_id', 'INTEGER DEFAULT NULL'],
    ['leased_by', 'TEXT DEFAULT NULL'],
    ['leased_at', 'TEXT DEFAULT NULL'],
    ['lease_token', 'TEXT DEFAULT NULL'],
    ['lease_expires_at', 'TEXT DEFAULT NULL'],
    ['http_status', 'INTEGER DEFAULT NULL'],
    ['rejection_code', 'TEXT DEFAULT NULL'],
    ['rejection_details_json', 'TEXT DEFAULT NULL'],
    ['superseded_by_event_id', 'INTEGER DEFAULT NULL'],
    ['corrects_event_id', 'INTEGER DEFAULT NULL'],
    ['correction_reason', 'TEXT DEFAULT NULL'],
    ['corrected_by', 'TEXT DEFAULT NULL'],
    ['corrected_at', 'TEXT DEFAULT NULL'],
    ['replay_count', 'INTEGER NOT NULL DEFAULT 0'],
    ['replayed_at', 'TEXT DEFAULT NULL'],
    ['replayed_by', 'TEXT DEFAULT NULL'],
  ];
  for (const [col, def] of outboxMigrations) {
    if (!obCols.has(col)) {
      db.exec(`ALTER TABLE outbox_events ADD COLUMN ${col} ${def};`);
    }
  }

  // Tier 1 AASB 16 Remediation Schema Additions (ERP.Leasing Remediation Plan §3.1-§3.4)
  db.exec(`
    CREATE TABLE IF NOT EXISTS lease_initial_conditions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      contract_id INTEGER NOT NULL REFERENCES lease_contracts(id) ON DELETE CASCADE,
      condition_type TEXT NOT NULL CHECK (condition_type IN (
        'INITIAL_DIRECT_COST', 'PREPAID_RENT', 'LEASE_INCENTIVE', 'RESTORATION_PROVISION'
      )),
      description TEXT NOT NULL DEFAULT '',
      amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0),
      is_future_value INTEGER NOT NULL DEFAULT 0 CHECK (is_future_value IN (0, 1)),
      discount_rate_annual REAL,
      pv_cents INTEGER NOT NULL DEFAULT 0,
      source_module TEXT NOT NULL DEFAULT 'MANUAL' CHECK (source_module IN ('MANUAL', 'PAYABLES', 'TREASURY')),
      source_ref TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );
    CREATE INDEX IF NOT EXISTS idx_lease_init_cond_contract ON lease_initial_conditions(contract_id);

    CREATE TABLE IF NOT EXISTS lease_reclassifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      as_of_date TEXT NOT NULL,
      entity_id TEXT NOT NULL DEFAULT 'default',
      ledger_id INTEGER NOT NULL DEFAULT 1,
      total_current_cents INTEGER NOT NULL DEFAULT 0,
      total_non_current_cents INTEGER NOT NULL DEFAULT 0,
      contract_count INTEGER NOT NULL DEFAULT 0,
      auto_reverse_date TEXT NOT NULL,
      breakdown_json TEXT NOT NULL DEFAULT '[]',
      outbox_event_id INTEGER REFERENCES outbox_events(id) ON DELETE SET NULL,
      created_by TEXT NOT NULL DEFAULT 'system',
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );
    CREATE INDEX IF NOT EXISTS idx_lease_reclass_date ON lease_reclassifications(as_of_date, entity_id, ledger_id);

    CREATE TABLE IF NOT EXISTS lease_modifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      contract_id INTEGER NOT NULL REFERENCES lease_contracts(id) ON DELETE CASCADE,
      modification_type TEXT NOT NULL CHECK (modification_type IN (
        'EARLY_TERMINATION', 'PARTIAL_SCOPE_REDUCTION', 'TERM_EXTENSION_REASSESSMENT', 'CPI_INDEX_ESCALATION'
      )),
      effective_date TEXT NOT NULL,
      recorded_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      schedule_version INTEGER NOT NULL DEFAULT 2,
      prior_liability_cents INTEGER NOT NULL DEFAULT 0,
      new_liability_cents INTEGER NOT NULL DEFAULT 0,
      liability_adjustment_cents INTEGER NOT NULL DEFAULT 0,
      prior_rou_asset_cents INTEGER NOT NULL DEFAULT 0,
      new_rou_asset_cents INTEGER NOT NULL DEFAULT 0,
      rou_adjustment_cents INTEGER NOT NULL DEFAULT 0,
      pnl_gain_loss_cents INTEGER NOT NULL DEFAULT 0,
      scope_reduction_pct REAL NOT NULL DEFAULT 0,
      revised_ibr_annual REAL,
      revised_monthly_payment_cents INTEGER,
      revised_remaining_months INTEGER,
      reason TEXT NOT NULL DEFAULT '',
      approved_by TEXT NOT NULL DEFAULT 'system',
      outbox_event_id INTEGER REFERENCES outbox_events(id) ON DELETE SET NULL
    );
    CREATE INDEX IF NOT EXISTS idx_lease_modifications_contract ON lease_modifications(contract_id, effective_date);
  `);

  const classCols = new Set(db.prepare('PRAGMA table_info(lease_classifications)').all().map((c) => c.name));
  if (!classCols.has('prepayments_cents')) {
    db.exec('ALTER TABLE lease_classifications ADD COLUMN prepayments_cents INTEGER NOT NULL DEFAULT 0;');
  }
  if (!classCols.has('restoration_provision_cents')) {
    db.exec('ALTER TABLE lease_classifications ADD COLUMN restoration_provision_cents INTEGER NOT NULL DEFAULT 0;');
  }

  const schedCols = new Set(db.prepare('PRAGMA table_info(lease_accounting_schedules)').all().map((c) => c.name));
  if (!schedCols.has('schedule_version')) {
    db.exec('ALTER TABLE lease_accounting_schedules ADD COLUMN schedule_version INTEGER NOT NULL DEFAULT 1;');
  }
  if (!schedCols.has('is_active')) {
    db.exec('ALTER TABLE lease_accounting_schedules ADD COLUMN is_active INTEGER NOT NULL DEFAULT 1;');
  }
  if (!schedCols.has('effective_from')) {
    db.exec('ALTER TABLE lease_accounting_schedules ADD COLUMN effective_from TEXT DEFAULT NULL;');
  }
  if (!schedCols.has('recorded_at')) {
    db.exec('ALTER TABLE lease_accounting_schedules ADD COLUMN recorded_at TEXT DEFAULT NULL;');
  }

  // Preserve legacy Novated lifecycle states without falsely translating pending or
  // historical terminal states into canonical deed actions. Existing databases are
  // upgraded in place; newly created databases already contain these columns.
  const novatedDeedCols = new Set(db.prepare('PRAGMA table_info(novated_deeds)').all().map((c) => c.name));
  if (!novatedDeedCols.has('legacy_lifecycle_status')) {
    db.exec("ALTER TABLE novated_deeds ADD COLUMN legacy_lifecycle_status TEXT NOT NULL DEFAULT ''; ");
  }
  if (!novatedDeedCols.has('lifecycle_reconciliation_status')) {
    db.exec("ALTER TABLE novated_deeds ADD COLUMN lifecycle_reconciliation_status TEXT NOT NULL DEFAULT 'NOT_REQUIRED';");
  }
  if (!novatedDeedCols.has('lifecycle_reconciled_at')) {
    db.exec('ALTER TABLE novated_deeds ADD COLUMN lifecycle_reconciled_at TEXT;');
  }
  if (!novatedDeedCols.has('lifecycle_reconciliation_reason')) {
    db.exec("ALTER TABLE novated_deeds ADD COLUMN lifecycle_reconciliation_reason TEXT NOT NULL DEFAULT '';");
  }

  // Tier 2 Enterprise & Multi-Entity Parity Schema Additions (§4.1-§4.3, §6.2)
  const lcCols2 = new Set(db.prepare('PRAGMA table_info(lease_contracts)').all().map((c) => c.name));
  if (!lcCols2.has('contract_direction')) {
    db.exec("ALTER TABLE lease_contracts ADD COLUMN contract_direction TEXT NOT NULL DEFAULT 'LEASE_IN';");
  }
  if (!lcCols2.has('parent_lease_id')) {
    db.exec('ALTER TABLE lease_contracts ADD COLUMN parent_lease_id INTEGER DEFAULT NULL;');
  }
  if (!lcCols2.has('currency')) {
    db.exec("ALTER TABLE lease_contracts ADD COLUMN currency TEXT NOT NULL DEFAULT 'AUD';");
  }
  if (!lcCols2.has('functional_currency')) {
    db.exec("ALTER TABLE lease_contracts ADD COLUMN functional_currency TEXT NOT NULL DEFAULT 'AUD';");
  }
  if (!lcCols2.has('initial_fx_rate')) {
    db.exec('ALTER TABLE lease_contracts ADD COLUMN initial_fx_rate REAL NOT NULL DEFAULT 1.0;');
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS lease_sublease_links (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sublease_id INTEGER NOT NULL REFERENCES lease_contracts(id) ON DELETE CASCADE,
      head_lease_id INTEGER NOT NULL REFERENCES lease_contracts(id) ON DELETE CASCADE,
      sublease_classification TEXT NOT NULL CHECK (sublease_classification IN ('FINANCE', 'OPERATING')),
      effective_date TEXT NOT NULL,
      proportion_pct REAL NOT NULL DEFAULT 1.0 CHECK (proportion_pct > 0 AND proportion_pct <= 1.0),
      derecognized_rou_cents INTEGER NOT NULL DEFAULT 0,
      net_investment_cents INTEGER NOT NULL DEFAULT 0,
      pnl_gain_loss_cents INTEGER NOT NULL DEFAULT 0,
      monthly_income_cents INTEGER NOT NULL DEFAULT 0,
      term_months INTEGER NOT NULL DEFAULT 12,
      discount_rate_annual REAL NOT NULL DEFAULT 0.06,
      created_by TEXT NOT NULL DEFAULT 'system',
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );
    CREATE INDEX IF NOT EXISTS idx_lease_sublease_head ON lease_sublease_links(head_lease_id);

    CREATE TABLE IF NOT EXISTS lease_asset_sync_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      contract_id INTEGER NOT NULL REFERENCES lease_contracts(id) ON DELETE CASCADE,
      event_type TEXT NOT NULL CHECK (event_type IN ('lease.activated', 'lease.modified', 'lease.terminated')),
      effective_date TEXT NOT NULL,
      rou_asset_cents INTEGER NOT NULL DEFAULT 0,
      useful_life_months INTEGER NOT NULL DEFAULT 36,
      payload_json TEXT NOT NULL DEFAULT '{}',
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'synced')),
      synced_asset_id INTEGER DEFAULT NULL,
      book_id TEXT NOT NULL DEFAULT 'default',
      ledger_id INTEGER NOT NULL DEFAULT 1,
      source_version INTEGER NOT NULL DEFAULT 0,
      attempts INTEGER NOT NULL DEFAULT 0,
      last_error TEXT NOT NULL DEFAULT '',
      synced_at TEXT DEFAULT NULL,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );
    CREATE INDEX IF NOT EXISTS idx_lease_asset_sync_status ON lease_asset_sync_events(status, id);

    CREATE TABLE IF NOT EXISTS lease_ibr_curves (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      entity_id TEXT NOT NULL DEFAULT 'default',
      currency TEXT NOT NULL DEFAULT 'AUD',
      tenor_months INTEGER NOT NULL CHECK (tenor_months >= 1),
      effective_from TEXT NOT NULL,
      ibr_annual REAL NOT NULL CHECK (ibr_annual >= 0 AND ibr_annual <= 1),
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );
    CREATE INDEX IF NOT EXISTS idx_lease_ibr_lookup ON lease_ibr_curves(entity_id, currency, tenor_months, effective_from DESC);

    CREATE TABLE IF NOT EXISTS lease_fx_remeasurements (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      contract_id INTEGER NOT NULL REFERENCES lease_contracts(id) ON DELETE CASCADE,
      as_of_date TEXT NOT NULL,
      lease_currency TEXT NOT NULL,
      functional_currency TEXT NOT NULL,
      historical_fx_rate REAL NOT NULL,
      closing_fx_rate REAL NOT NULL,
      foreign_liability_cents INTEGER NOT NULL DEFAULT 0,
      carrying_functional_liability_cents INTEGER NOT NULL DEFAULT 0,
      remeasured_functional_liability_cents INTEGER NOT NULL DEFAULT 0,
      unrealized_fx_gain_loss_cents INTEGER NOT NULL DEFAULT 0,
      rou_historical_functional_cents INTEGER NOT NULL DEFAULT 0,
      outbox_event_id INTEGER REFERENCES outbox_events(id) ON DELETE SET NULL,
      created_by TEXT NOT NULL DEFAULT 'system',
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );
  `);
  const syncCols = new Set(db.prepare('PRAGMA table_info(lease_asset_sync_events)').all().map((c) => c.name));
  if (!syncCols.has('book_id')) db.exec("ALTER TABLE lease_asset_sync_events ADD COLUMN book_id TEXT NOT NULL DEFAULT 'default'");
  if (!syncCols.has('ledger_id')) db.exec('ALTER TABLE lease_asset_sync_events ADD COLUMN ledger_id INTEGER NOT NULL DEFAULT 1');
  if (!syncCols.has('source_version')) db.exec('ALTER TABLE lease_asset_sync_events ADD COLUMN source_version INTEGER NOT NULL DEFAULT 0');
  if (!syncCols.has('attempts')) db.exec('ALTER TABLE lease_asset_sync_events ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0');
  if (!syncCols.has('last_error')) db.exec("ALTER TABLE lease_asset_sync_events ADD COLUMN last_error TEXT NOT NULL DEFAULT ''");
  if (!syncCols.has('synced_at')) db.exec('ALTER TABLE lease_asset_sync_events ADD COLUMN synced_at TEXT DEFAULT NULL');
}

export function ensureLeasingSchema(db) {
  const nested = Boolean(db.isTransaction);
  const savepoint = 'sp_ensure_leasing_schema';
  db.exec(nested ? `SAVEPOINT ${savepoint};` : 'BEGIN IMMEDIATE;');
  try {
    applyLeasingSchema(db);
    db.exec(nested ? `RELEASE SAVEPOINT ${savepoint};` : 'COMMIT;');
  } catch (err) {
    try {
      db.exec(nested ? `ROLLBACK TO SAVEPOINT ${savepoint}; RELEASE SAVEPOINT ${savepoint};` : 'ROLLBACK;');
    } catch {
      // Preserve the original schema error if rollback cleanup also fails.
    }
    throw err;
  }
}

export function openLeasingDatabase(dbPath) {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  if (dbPath !== ':memory:') {
    db.exec('PRAGMA journal_mode = WAL;');
  }
  ensureLeasingSchema(db);
  return db;
}
