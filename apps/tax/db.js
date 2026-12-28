/**
 * Isolated SQLite Database for Entry.Tax (`apps/tax/db.js`).
 *
 * Implements Layer 3 / Wave 3 schema from
 * `devdocs/plans/2026-11-20-entry_tax_mini_spec.md`:
 * - tax_codes, tax_periods (OPEN / REVIEW / LODGED / LOCKED)
 * - loan_interest_tax_summaries (redraw tainting & apportionment)
 * - cgt_parcels & cgt_disposals
 * - fbt_packaging_records
 * - tax_review_packs (immutable SHA-256 accountant review bundles)
 */

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export function ensureTaxSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS tax_periods (
      tax_period_id TEXT PRIMARY KEY,
      book_id       TEXT NOT NULL DEFAULT 'default',
      period_type   TEXT NOT NULL CHECK (period_type IN ('MONTHLY', 'QUARTERLY', 'ANNUAL', 'FBT_YEAR')),
      start_date    TEXT NOT NULL,
      end_date      TEXT NOT NULL,
      status        TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'REVIEW', 'LODGED', 'LOCKED')),
      created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      updated_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );

    CREATE TABLE IF NOT EXISTS tax_period_status_audit (
      id                    INTEGER PRIMARY KEY AUTOINCREMENT,
      tax_period_id         TEXT NOT NULL REFERENCES tax_periods(tax_period_id) ON DELETE CASCADE,
      from_status           TEXT NOT NULL,
      to_status             TEXT NOT NULL,
      actor_id              TEXT NOT NULL,
      reason                TEXT NOT NULL DEFAULT '',
      is_exceptional_reopen INTEGER NOT NULL DEFAULT 0 CHECK (is_exceptional_reopen IN (0, 1)),
      created_at            TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );

    CREATE TRIGGER IF NOT EXISTS trg_tax_periods_status_transition
    BEFORE UPDATE OF status ON tax_periods
    WHEN OLD.status != NEW.status AND NOT (
      (OLD.status = 'OPEN' AND NEW.status = 'REVIEW') OR
      (OLD.status = 'REVIEW' AND NEW.status IN ('OPEN', 'LODGED')) OR
      (OLD.status = 'LODGED' AND NEW.status = 'LOCKED') OR
      (
        OLD.status IN ('LODGED', 'LOCKED') AND NEW.status = 'OPEN' AND EXISTS (
          SELECT 1 FROM tax_period_status_audit a
          WHERE a.tax_period_id = OLD.tax_period_id
            AND a.from_status = OLD.status
            AND a.to_status = 'OPEN'
            AND a.is_exceptional_reopen = 1
            AND a.created_at >= OLD.updated_at
        )
      )
    )
    BEGIN
      SELECT RAISE(ABORT, 'TAX_PERIOD_INVALID_STATUS_TRANSITION');
    END;

    CREATE TABLE IF NOT EXISTS loan_interest_tax_summaries (
      summary_id                  TEXT PRIMARY KEY,
      book_id                     TEXT NOT NULL DEFAULT 'default',
      facility_id                 TEXT NOT NULL,
      tax_period_id               TEXT NOT NULL REFERENCES tax_periods(tax_period_id) ON DELETE CASCADE,
      idempotency_key             TEXT UNIQUE,
      total_accrued_interest_cents INTEGER NOT NULL DEFAULT 0,
      deductible_interest_cents   INTEGER NOT NULL DEFAULT 0,
      non_deductible_interest_cents INTEGER NOT NULL DEFAULT 0,
      unclassified_interest_cents INTEGER NOT NULL DEFAULT 0,
      active_deductible_ratio_bps INTEGER NOT NULL DEFAULT 0,
      redraw_events_count         INTEGER NOT NULL DEFAULT 0,
      unverified_redraw_cents     INTEGER NOT NULL DEFAULT 0,
      source_snapshot_hash        TEXT NOT NULL,
      request_id                  TEXT NOT NULL DEFAULT '',
      created_at                  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );

    CREATE TABLE IF NOT EXISTS cgt_parcels (
      parcel_id              TEXT PRIMARY KEY,
      book_id                TEXT NOT NULL DEFAULT 'default',
      asset_ref_type         TEXT NOT NULL CHECK (asset_ref_type IN ('INVESTMENT_HOLDING', 'FIXED_ASSET')),
      asset_ref_id           TEXT NOT NULL,
      acquired_date          TEXT NOT NULL,
      cost_base_cents        INTEGER NOT NULL DEFAULT 0,
      incidental_costs_cents INTEGER NOT NULL DEFAULT 0,
      remaining_units_scaled TEXT NOT NULL DEFAULT '0',
      evidence_doc_id        TEXT,
      created_at             TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );

    CREATE TABLE IF NOT EXISTS fbt_packaging_records (
      fbt_record_id             TEXT PRIMARY KEY,
      book_id                   TEXT NOT NULL DEFAULT 'default',
      fbt_year                  TEXT NOT NULL,
      employee_party_id         TEXT NOT NULL,
      lease_contract_id         TEXT,
      packaging_mode            TEXT NOT NULL CHECK (packaging_mode IN ('NOVATED_PACKAGING', 'EXEMPT_EV', 'STANDARD_BENEFIT')),
      gross_taxable_value_cents INTEGER NOT NULL DEFAULT 0,
      pre_tax_sacrifice_cents   INTEGER NOT NULL DEFAULT 0,
      post_tax_ecm_cents        INTEGER NOT NULL DEFAULT 0,
      net_fbt_exposure_cents    INTEGER NOT NULL DEFAULT 0,
      rfba_cents                INTEGER NOT NULL DEFAULT 0,
      created_at                TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );

    CREATE TABLE IF NOT EXISTS employee_vehicle_gst_component_assessments (
      assessment_id TEXT PRIMARY KEY,
      idempotency_key TEXT NOT NULL,
      book_id TEXT NOT NULL DEFAULT 'default',
      tax_period_id TEXT NOT NULL REFERENCES tax_periods(tax_period_id) ON DELETE RESTRICT,
      agreement_id TEXT NOT NULL,
      profile_id INTEGER NOT NULL CHECK (profile_id > 0),
      deed_id INTEGER,
      invoice_id TEXT NOT NULL,
      invoice_component_id TEXT NOT NULL,
      arrangement_type TEXT NOT NULL CHECK (arrangement_type IN (
        'FULL_NOVATION', 'SPLIT_FULL_NOVATION', 'PARTIAL_NOVATION', 'REIMBURSEMENT'
      )),
      component_type TEXT NOT NULL,
      supplier_gst_registered INTEGER NOT NULL CHECK (supplier_gst_registered IN (0, 1)),
      recipient_party_type TEXT NOT NULL CHECK (recipient_party_type IN ('EMPLOYER', 'EMPLOYEE', 'ASSOCIATE', 'OTHER')),
      claimant_gst_registered INTEGER NOT NULL CHECK (claimant_gst_registered IN (0, 1)),
      supply_tax_status TEXT NOT NULL CHECK (supply_tax_status IN ('TAXABLE', 'GST_FREE', 'INPUT_TAXED', 'MIXED', 'UNKNOWN')),
      tax_invoice_status TEXT NOT NULL CHECK (tax_invoice_status IN ('HELD', 'WAIVER_APPLIES', 'NOT_REQUIRED', 'MISSING', 'DISPUTED')),
      tax_invoice_recipient TEXT NOT NULL DEFAULT '',
      tax_invoice_reference TEXT NOT NULL DEFAULT '',
      taxable_supply_to_employer INTEGER NOT NULL CHECK (taxable_supply_to_employer IN (0, 1)),
      purchase_on_behalf_of_employer INTEGER NOT NULL CHECK (purchase_on_behalf_of_employer IN (0, 1)),
      creditable_purpose_bps INTEGER NOT NULL CHECK (creditable_purpose_bps BETWEEN 0 AND 10000),
      input_taxed_activity_bps INTEGER NOT NULL CHECK (input_taxed_activity_bps BETWEEN 0 AND 10000),
      invoice_gross_cents INTEGER NOT NULL CHECK (invoice_gross_cents >= 0),
      invoice_gst_cents INTEGER NOT NULL CHECK (invoice_gst_cents >= 0 AND invoice_gst_cents <= invoice_gross_cents),
      car_limit_applies INTEGER NOT NULL CHECK (car_limit_applies IN (0, 1)),
      car_limit_gst_cap_cents INTEGER,
      assessment_outcome TEXT NOT NULL CHECK (assessment_outcome IN ('ELIGIBLE', 'PARTIAL', 'INELIGIBLE', 'REVIEW_REQUIRED')),
      assessed_itc_cents INTEGER NOT NULL CHECK (assessed_itc_cents >= 0 AND assessed_itc_cents <= invoice_gst_cents),
      effective_date TEXT NOT NULL,
      rule_version TEXT NOT NULL,
      evidence_json TEXT NOT NULL,
      rationale TEXT NOT NULL,
      assessor_user_id TEXT NOT NULL,
      payload_hash TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      UNIQUE (book_id, tax_period_id, invoice_id, invoice_component_id, payload_hash),
      CHECK (car_limit_gst_cap_cents IS NULL OR car_limit_gst_cap_cents >= 0),
      CHECK (car_limit_applies = 0 OR car_limit_gst_cap_cents IS NOT NULL),
      CHECK (assessment_outcome NOT IN ('INELIGIBLE', 'REVIEW_REQUIRED') OR assessed_itc_cents = 0),
      CHECK (assessment_outcome <> 'ELIGIBLE' OR assessed_itc_cents > 0),
      CHECK (arrangement_type <> 'PARTIAL_NOVATION' OR taxable_supply_to_employer = 1 OR assessed_itc_cents = 0),
      CHECK (assessed_itc_cents = 0 OR (
        supplier_gst_registered = 1 AND claimant_gst_registered = 1 AND
        supply_tax_status IN ('TAXABLE', 'MIXED') AND
        tax_invoice_status IN ('HELD', 'WAIVER_APPLIES') AND
        (recipient_party_type = 'EMPLOYER' OR purchase_on_behalf_of_employer = 1)
      )),
      CHECK (car_limit_applies = 0 OR car_limit_gst_cap_cents IS NULL OR assessed_itc_cents <= car_limit_gst_cap_cents)
    );

    CREATE TABLE IF NOT EXISTS employee_vehicle_fbt_assessments (
      assessment_id TEXT PRIMARY KEY,
      idempotency_key TEXT NOT NULL,
      book_id TEXT NOT NULL DEFAULT 'default',
      tax_period_id TEXT NOT NULL REFERENCES tax_periods(tax_period_id) ON DELETE RESTRICT,
      agreement_id TEXT NOT NULL,
      profile_id INTEGER NOT NULL CHECK (profile_id > 0),
      deed_id INTEGER,
      employee_party_id TEXT NOT NULL,
      fbt_year TEXT NOT NULL,
      assessment_version INTEGER NOT NULL CHECK (assessment_version > 0),
      benefit_category TEXT NOT NULL CHECK (benefit_category IN ('CAR', 'PROPERTY', 'RESIDUAL', 'EXEMPT_EV', 'OTHER')),
      tax_treatment TEXT NOT NULL CHECK (tax_treatment IN ('TAXABLE', 'EXEMPT', 'NO_BENEFIT', 'REVIEW_REQUIRED')),
      valuation_method TEXT NOT NULL CHECK (valuation_method IN ('STATUTORY_FORMULA', 'OPERATING_COST', 'EXEMPT', 'OTHER', 'NOT_ASSESSED')),
      held_from TEXT,
      held_to TEXT,
      gross_taxable_value_cents INTEGER NOT NULL CHECK (gross_taxable_value_cents >= 0),
      taxable_value_cents INTEGER NOT NULL CHECK (taxable_value_cents >= 0),
      employee_contribution_cents INTEGER NOT NULL CHECK (employee_contribution_cents >= 0),
      pre_tax_sacrifice_cents INTEGER NOT NULL CHECK (pre_tax_sacrifice_cents >= 0),
      post_tax_recipient_contribution_cents INTEGER NOT NULL CHECK (post_tax_recipient_contribution_cents >= 0),
      fbt_rate_bps INTEGER,
      gross_up_type TEXT CHECK (gross_up_type IN ('TYPE_1', 'TYPE_2', 'NOT_APPLICABLE')),
      gross_up_rate_scaled INTEGER,
      fbt_payable_cents INTEGER NOT NULL CHECK (fbt_payable_cents >= 0),
      rfba_taxable_value_cents INTEGER NOT NULL CHECK (rfba_taxable_value_cents >= 0),
      calculation_version TEXT NOT NULL,
      rule_version TEXT NOT NULL,
      payload_hash TEXT NOT NULL,
      calculation_inputs_json TEXT NOT NULL,
      calculation_outputs_json TEXT NOT NULL,
      evidence_json TEXT NOT NULL,
      rationale TEXT NOT NULL,
      assessor_user_id TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      UNIQUE (book_id, agreement_id, fbt_year, assessment_version),
      CHECK (tax_treatment <> 'NO_BENEFIT' OR (taxable_value_cents = 0 AND rfba_taxable_value_cents = 0 AND fbt_payable_cents = 0)),
      CHECK (tax_treatment <> 'EXEMPT' OR fbt_payable_cents = 0),
      CHECK (tax_treatment <> 'REVIEW_REQUIRED' OR fbt_payable_cents = 0)
    );

    CREATE TABLE IF NOT EXISTS employee_vehicle_gst_assessment_decisions (
      assessment_id TEXT PRIMARY KEY REFERENCES employee_vehicle_gst_component_assessments(assessment_id) ON DELETE RESTRICT,
      approver_user_id TEXT NOT NULL,
      decision TEXT NOT NULL CHECK (decision IN ('APPROVED', 'REJECTED')),
      rationale TEXT NOT NULL,
      decided_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );

    CREATE TABLE IF NOT EXISTS employee_vehicle_fbt_assessment_decisions (
      assessment_id TEXT PRIMARY KEY REFERENCES employee_vehicle_fbt_assessments(assessment_id) ON DELETE RESTRICT,
      approver_user_id TEXT NOT NULL,
      decision TEXT NOT NULL CHECK (decision IN ('APPROVED', 'REJECTED')),
      rationale TEXT NOT NULL,
      decided_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );

    CREATE UNIQUE INDEX IF NOT EXISTS idx_employee_vehicle_gst_assessment_idempotency
      ON employee_vehicle_gst_component_assessments(book_id, idempotency_key);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_employee_vehicle_fbt_assessment_idempotency
      ON employee_vehicle_fbt_assessments(book_id, idempotency_key);
    CREATE INDEX IF NOT EXISTS idx_employee_vehicle_gst_assessments_period
      ON employee_vehicle_gst_component_assessments(book_id, tax_period_id, effective_date);
    CREATE INDEX IF NOT EXISTS idx_employee_vehicle_fbt_assessments_period
      ON employee_vehicle_fbt_assessments(book_id, tax_period_id, employee_party_id, fbt_year);
    CREATE TRIGGER IF NOT EXISTS trg_employee_vehicle_gst_assessment_immutable_update
      BEFORE UPDATE ON employee_vehicle_gst_component_assessments
      BEGIN SELECT RAISE(ABORT, 'GST component assessments are immutable; create a corrected assessment.'); END;
    CREATE TRIGGER IF NOT EXISTS trg_employee_vehicle_gst_assessment_immutable_delete
      BEFORE DELETE ON employee_vehicle_gst_component_assessments
      BEGIN SELECT RAISE(ABORT, 'GST component assessments cannot be deleted.'); END;
    CREATE TRIGGER IF NOT EXISTS trg_employee_vehicle_fbt_assessment_immutable_update
      BEFORE UPDATE ON employee_vehicle_fbt_assessments
      BEGIN SELECT RAISE(ABORT, 'FBT assessments are immutable; create a new version.'); END;
    CREATE TRIGGER IF NOT EXISTS trg_employee_vehicle_fbt_assessment_immutable_delete
      BEFORE DELETE ON employee_vehicle_fbt_assessments
      BEGIN SELECT RAISE(ABORT, 'FBT assessments cannot be deleted.'); END;
    CREATE TRIGGER IF NOT EXISTS trg_employee_vehicle_gst_decision_independent
      BEFORE INSERT ON employee_vehicle_gst_assessment_decisions
      WHEN NEW.approver_user_id = (SELECT assessor_user_id FROM employee_vehicle_gst_component_assessments WHERE assessment_id = NEW.assessment_id)
      BEGIN SELECT RAISE(ABORT, 'GST assessment requires an independent approver.'); END;
    CREATE TRIGGER IF NOT EXISTS trg_employee_vehicle_fbt_decision_independent
      BEFORE INSERT ON employee_vehicle_fbt_assessment_decisions
      WHEN NEW.approver_user_id = (SELECT assessor_user_id FROM employee_vehicle_fbt_assessments WHERE assessment_id = NEW.assessment_id)
      BEGIN SELECT RAISE(ABORT, 'FBT assessment requires an independent approver.'); END;
    CREATE TRIGGER IF NOT EXISTS trg_employee_vehicle_gst_decision_immutable_update
      BEFORE UPDATE ON employee_vehicle_gst_assessment_decisions
      BEGIN SELECT RAISE(ABORT, 'GST assessment decisions are immutable.'); END;
    CREATE TRIGGER IF NOT EXISTS trg_employee_vehicle_gst_decision_immutable_delete
      BEFORE DELETE ON employee_vehicle_gst_assessment_decisions
      BEGIN SELECT RAISE(ABORT, 'GST assessment decisions cannot be deleted.'); END;
    CREATE TRIGGER IF NOT EXISTS trg_employee_vehicle_fbt_decision_immutable_update
      BEFORE UPDATE ON employee_vehicle_fbt_assessment_decisions
      BEGIN SELECT RAISE(ABORT, 'FBT assessment decisions are immutable.'); END;
    CREATE TRIGGER IF NOT EXISTS trg_employee_vehicle_fbt_decision_immutable_delete
      BEFORE DELETE ON employee_vehicle_fbt_assessment_decisions
      BEGIN SELECT RAISE(ABORT, 'FBT assessment decisions cannot be deleted.'); END;

    CREATE TABLE IF NOT EXISTS tax_review_packs (
      review_pack_id   TEXT PRIMARY KEY,
      book_id          TEXT NOT NULL DEFAULT 'default',
      tax_period_id    TEXT NOT NULL REFERENCES tax_periods(tax_period_id) ON DELETE CASCADE,
      workpaper_json   TEXT NOT NULL,
      pack_sha256      TEXT NOT NULL,
      evidence_doc_ids TEXT NOT NULL DEFAULT '[]',
      request_id       TEXT NOT NULL DEFAULT '',
      created_by       TEXT NOT NULL DEFAULT 'system',
      created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );
  `);
}

export function openTaxDatabase(dbPath = ':memory:') {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  if (dbPath !== ':memory:') {
    db.exec('PRAGMA journal_mode = WAL;');
  }
  ensureTaxSchema(db);
  return db;
}
