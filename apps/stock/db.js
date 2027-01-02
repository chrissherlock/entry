/**
 * Isolated SQLite database for Entry.Stock (`<dataDir>/apps/stock/<slug>.db`).
 *
 * Strictly separate from Entry's ledger SQLite database: ledger, GL account,
 * and journal entry IDs are stored as plain integer references (never SQLite
 * foreign keys into Entry's tables).
 */

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export function ensureStockAppSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS stock_migrations (
      key TEXT PRIMARY KEY,
      migrated_rows INTEGER NOT NULL DEFAULT 0,
      completed_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );

    CREATE TABLE IF NOT EXISTS inventory_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ledger_id INTEGER NOT NULL,
      sku TEXT NOT NULL COLLATE NOCASE,
      name TEXT NOT NULL,
      costing_method TEXT NOT NULL DEFAULT 'weighted_average' CHECK (costing_method IN ('weighted_average', 'fifo')),
      inventory_account_id INTEGER NOT NULL,
      cogs_account_id INTEGER NOT NULL,
      shrinkage_account_id INTEGER,
      quantity_on_hand REAL NOT NULL DEFAULT 0,
      total_value_cents INTEGER NOT NULL DEFAULT 0 CHECK (total_value_cents >= 0),
      unit_cost_cents INTEGER NOT NULL DEFAULT 0 CHECK (unit_cost_cents >= 0),
      fifo_layers_json TEXT NOT NULL DEFAULT '[]',
      is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
      created_at TEXT NOT NULL,
      UNIQUE (ledger_id, sku)
    );

    CREATE TABLE IF NOT EXISTS inventory_movements (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      item_id INTEGER NOT NULL REFERENCES inventory_items(id) ON DELETE CASCADE,
      ledger_id INTEGER NOT NULL,
      movement_type TEXT NOT NULL CHECK (movement_type IN ('purchase', 'sale', 'count_adjustment')),
      movement_date TEXT NOT NULL,
      quantity_delta REAL NOT NULL,
      unit_cost_cents INTEGER NOT NULL DEFAULT 0,
      total_cost_cents INTEGER NOT NULL DEFAULT 0,
      journal_entry_id INTEGER,
      costing_before_json TEXT,
      costing_after_json TEXT,
      notes TEXT NOT NULL DEFAULT '',
      created_by_username TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_inventory_items_ledger
      ON inventory_items(ledger_id, is_active, sku);
    CREATE INDEX IF NOT EXISTS idx_inventory_movements_item
      ON inventory_movements(item_id, movement_date, id);

    CREATE TABLE IF NOT EXISTS stock_stocktake_sessions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ledger_id INTEGER NOT NULL,
      item_id INTEGER NOT NULL REFERENCES inventory_items(id) ON DELETE RESTRICT,
      status TEXT NOT NULL DEFAULT 'OPEN_COUNT'
        CHECK (status IN ('OPEN_COUNT', 'PENDING_APPROVAL', 'POSTED', 'CANCELLED')),
      counted_quantity REAL,
      variance_quantity REAL,
      variance_cents INTEGER,
      unit_cost_cents INTEGER,
      movement_date TEXT NOT NULL,
      notes TEXT NOT NULL DEFAULT '',
      submitted_by TEXT,
      submitted_at TEXT,
      approved_by TEXT,
      approved_at TEXT,
      rejected_by TEXT,
      rejected_at TEXT,
      rejection_reason TEXT NOT NULL DEFAULT '',
      posted_movement_id INTEGER,
      created_by TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_stock_stocktake_sessions_ledger
      ON stock_stocktake_sessions(ledger_id, item_id, status, id);

    CREATE TABLE IF NOT EXISTS stock_inventory_outbox (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      idempotency_key TEXT NOT NULL UNIQUE,
      request_key TEXT NOT NULL,
      request_payload_hash TEXT NOT NULL,
      operation_response_json TEXT,
      event_type TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      ledger_id INTEGER NOT NULL,
      aggregate_id INTEGER NOT NULL,
      effective_date TEXT NOT NULL,
      external_ref TEXT NOT NULL,
      description TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      initiating_provenance_json TEXT,
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'posted', 'failed', 'dead_letter')),
      journal_entry_id INTEGER,
      ledger_event_id INTEGER,
      request_id TEXT,
      response_json TEXT,
      last_error TEXT,
      attempts INTEGER NOT NULL DEFAULT 0,
      replay_count INTEGER NOT NULL DEFAULT 0,
      last_replayed_at TEXT,
      last_replayed_by TEXT,
      next_retry_at TEXT,
      lease_token TEXT,
      lease_expires_at TEXT,
      posted_at TEXT,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_stock_inventory_outbox_request
      ON stock_inventory_outbox(ledger_id, request_key);

    CREATE TABLE IF NOT EXISTS stock_inventory_commands (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ledger_id INTEGER NOT NULL,
      request_key TEXT NOT NULL,
      request_payload_hash TEXT NOT NULL,
      response_json TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      UNIQUE (ledger_id, request_key)
    );
    CREATE INDEX IF NOT EXISTS idx_stock_inventory_outbox_delivery
      ON stock_inventory_outbox(ledger_id, status, next_retry_at, id);
    CREATE INDEX IF NOT EXISTS idx_stock_inventory_outbox_movement
      ON stock_inventory_outbox(ledger_id, aggregate_id, id);
    CREATE TABLE IF NOT EXISTS stock_inventory_outbox_replays (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      outbox_event_id INTEGER NOT NULL,
      ledger_id INTEGER NOT NULL,
      principal_type TEXT NOT NULL CHECK (principal_type IN ('human', 'integration')),
      principal_id TEXT NOT NULL,
      actor_username TEXT,
      reason TEXT NOT NULL,
      previous_status TEXT NOT NULL,
      previous_error TEXT,
      confirmed_period_reopened INTEGER NOT NULL DEFAULT 0 CHECK (confirmed_period_reopened IN (0, 1)),
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_stock_inventory_outbox_replays_event
      ON stock_inventory_outbox_replays(ledger_id, outbox_event_id, id);
    CREATE TABLE IF NOT EXISTS stock_inventory_movement_corrections (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ledger_id INTEGER NOT NULL,
      original_movement_id INTEGER NOT NULL,
      original_outbox_event_id INTEGER NOT NULL,
      original_ledger_event_id INTEGER NOT NULL,
      original_journal_entry_id INTEGER NOT NULL,
      compensating_movement_id INTEGER NOT NULL UNIQUE,
      compensating_outbox_event_id INTEGER NOT NULL UNIQUE,
      request_key TEXT NOT NULL,
      request_payload_hash TEXT NOT NULL,
      reason TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'posted', 'dead_letter')),
      compensating_ledger_event_id INTEGER,
      compensating_journal_entry_id INTEGER,
      created_by_username TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      UNIQUE (ledger_id, original_movement_id),
      UNIQUE (ledger_id, request_key)
    );

    CREATE TABLE IF NOT EXISTS stock_inventory_cost_revaluation_batches (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ledger_id INTEGER NOT NULL CHECK (ledger_id > 0),
      entity_id TEXT NOT NULL CHECK (length(trim(entity_id)) > 0),
      item_id INTEGER NOT NULL CHECK (item_id > 0),
      corrected_movement_id INTEGER NOT NULL CHECK (corrected_movement_id > 0),
      correction_id INTEGER NOT NULL CHECK (correction_id > 0),
      replay_id TEXT NOT NULL CHECK (length(replay_id) = 36),
      costing_method TEXT NOT NULL CHECK (costing_method IN ('fifo', 'weighted_average')),
      request_fingerprint_version INTEGER NOT NULL CHECK (request_fingerprint_version = 1),
      request_fingerprint_algorithm TEXT NOT NULL CHECK (request_fingerprint_algorithm = 'sha256'),
      request_fingerprint TEXT NOT NULL CHECK (length(request_fingerprint) = 64 AND request_fingerprint NOT GLOB '*[^0-9a-f]*'),
      derived_facts_fingerprint_version INTEGER NOT NULL CHECK (derived_facts_fingerprint_version = 1),
      derived_facts_fingerprint_algorithm TEXT NOT NULL CHECK (derived_facts_fingerprint_algorithm = 'sha256'),
      derived_facts_fingerprint TEXT NOT NULL CHECK (length(derived_facts_fingerprint) = 64 AND derived_facts_fingerprint NOT GLOB '*[^0-9a-f]*'),
      conservation_json TEXT NOT NULL CHECK (json_valid(conservation_json)),
      eligible_affected_issue_event_count INTEGER NOT NULL CHECK (eligible_affected_issue_event_count >= 0),
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      UNIQUE (ledger_id, correction_id),
      UNIQUE (ledger_id, replay_id)
    );

    CREATE TABLE IF NOT EXISTS stock_inventory_cost_revaluation_batch_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      batch_id INTEGER NOT NULL REFERENCES stock_inventory_cost_revaluation_batches(id) ON DELETE RESTRICT,
      ledger_id INTEGER NOT NULL CHECK (ledger_id > 0),
      affected_issue_movement_id INTEGER NOT NULL CHECK (affected_issue_movement_id > 0),
      outbox_event_id INTEGER NOT NULL UNIQUE REFERENCES stock_inventory_outbox(id) ON DELETE RESTRICT,
      idempotency_key TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      UNIQUE (batch_id, affected_issue_movement_id)
    );
    CREATE INDEX IF NOT EXISTS idx_stock_reval_batch_events_batch
      ON stock_inventory_cost_revaluation_batch_events(batch_id, affected_issue_movement_id);

    CREATE TRIGGER IF NOT EXISTS trg_stock_cost_reval_batches_no_update
    BEFORE UPDATE ON stock_inventory_cost_revaluation_batches
    BEGIN
      SELECT RAISE(ABORT, 'Stock cost-revaluation batch manifests are immutable.');
    END;
    CREATE TRIGGER IF NOT EXISTS trg_stock_cost_reval_batches_no_delete
    BEFORE DELETE ON stock_inventory_cost_revaluation_batches
    BEGIN
      SELECT RAISE(ABORT, 'Stock cost-revaluation batch manifests are immutable.');
    END;
    CREATE TRIGGER IF NOT EXISTS trg_stock_cost_reval_batch_events_no_update
    BEFORE UPDATE ON stock_inventory_cost_revaluation_batch_events
    BEGIN
      SELECT RAISE(ABORT, 'Stock cost-revaluation batch-event links are immutable.');
    END;
    CREATE TRIGGER IF NOT EXISTS trg_stock_cost_reval_batch_events_no_delete
    BEFORE DELETE ON stock_inventory_cost_revaluation_batch_events
    BEGIN
      SELECT RAISE(ABORT, 'Stock cost-revaluation batch-event links are immutable.');
    END;
    CREATE TRIGGER IF NOT EXISTS trg_stock_outbox_reval_immutable_facts
    BEFORE UPDATE ON stock_inventory_outbox
    WHEN OLD.event_type = 'STOCK_INVENTORY_COST_REVALUED' AND (
      NEW.idempotency_key IS NOT OLD.idempotency_key OR
      NEW.request_key IS NOT OLD.request_key OR
      NEW.request_payload_hash IS NOT OLD.request_payload_hash OR
      NEW.event_type IS NOT OLD.event_type OR
      NEW.entity_id IS NOT OLD.entity_id OR
      NEW.ledger_id IS NOT OLD.ledger_id OR
      NEW.aggregate_id IS NOT OLD.aggregate_id OR
      NEW.effective_date IS NOT OLD.effective_date OR
      NEW.external_ref IS NOT OLD.external_ref OR
      NEW.description IS NOT OLD.description OR
      NEW.payload_json IS NOT OLD.payload_json OR
      NEW.initiating_provenance_json IS NOT OLD.initiating_provenance_json
    )
    BEGIN
      SELECT RAISE(ABORT, 'Immutable Stock cost-revaluation event facts cannot be modified.');
    END;
    CREATE TRIGGER IF NOT EXISTS trg_stock_outbox_reval_no_delete
    BEFORE DELETE ON stock_inventory_outbox
    WHEN OLD.event_type = 'STOCK_INVENTORY_COST_REVALUED'
    BEGIN
      SELECT RAISE(ABORT, 'Persisted Stock cost-revaluation outbox events cannot be deleted.');
    END;

    CREATE TABLE IF NOT EXISTS stock_inventory_fifo_layers (
      layer_id TEXT PRIMARY KEY,
      ledger_id INTEGER NOT NULL,
      item_id INTEGER NOT NULL REFERENCES inventory_items(id),
      source_movement_id INTEGER NOT NULL UNIQUE REFERENCES inventory_movements(id),
      original_quantity REAL NOT NULL CHECK (original_quantity > 0),
      unit_cost_cents INTEGER NOT NULL CHECK (unit_cost_cents > 0),
      original_cost_cents INTEGER NOT NULL CHECK (original_cost_cents > 0),
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_stock_fifo_layers_item
      ON stock_inventory_fifo_layers(ledger_id, item_id, source_movement_id);

    CREATE TABLE IF NOT EXISTS stock_inventory_fifo_allocations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ledger_id INTEGER NOT NULL,
      item_id INTEGER NOT NULL REFERENCES inventory_items(id),
      issue_movement_id INTEGER NOT NULL REFERENCES inventory_movements(id),
      layer_id TEXT NOT NULL REFERENCES stock_inventory_fifo_layers(layer_id),
      allocation_sequence INTEGER NOT NULL CHECK (allocation_sequence > 0),
      quantity REAL NOT NULL CHECK (quantity > 0),
      carrying_amount_cents INTEGER NOT NULL CHECK (carrying_amount_cents >= 0),
      created_at TEXT NOT NULL,
      UNIQUE (ledger_id, issue_movement_id, allocation_sequence),
      UNIQUE (ledger_id, issue_movement_id, layer_id)
    );
    CREATE INDEX IF NOT EXISTS idx_stock_fifo_allocations_layer
      ON stock_inventory_fifo_allocations(ledger_id, layer_id, issue_movement_id);

    CREATE INDEX IF NOT EXISTS idx_stock_inventory_corrections_status
      ON stock_inventory_movement_corrections(ledger_id, status, id);
    CREATE TRIGGER IF NOT EXISTS trg_stock_inventory_outbox_replays_no_update
    BEFORE UPDATE ON stock_inventory_outbox_replays
    BEGIN
      SELECT RAISE(ABORT, 'Stock inventory outbox replay history is append-only.');
    END;
    CREATE TRIGGER IF NOT EXISTS trg_stock_inventory_outbox_replays_no_delete
    BEFORE DELETE ON stock_inventory_outbox_replays
    BEGIN
      SELECT RAISE(ABORT, 'Stock inventory outbox replay history is append-only.');
    END;

    -- Layer 3: Consumables & Supplies (BUSINESS & PERSONAL)
    CREATE TABLE IF NOT EXISTS stock_consumable_items (
      id                  INTEGER PRIMARY KEY AUTOINCREMENT,
      book_id             TEXT NOT NULL DEFAULT 'default',
      sku_or_code         TEXT NOT NULL,
      name                TEXT NOT NULL,
      item_class          TEXT NOT NULL DEFAULT 'CONSUMABLE' CHECK (item_class IN ('RESALE', 'CONSUMABLE', 'MATERIAL')),
      profile_category    TEXT NOT NULL DEFAULT 'general',
      unit_name           TEXT NOT NULL DEFAULT 'unit',
      pack_name           TEXT NOT NULL DEFAULT 'pack',
      pack_size_units     INTEGER NOT NULL DEFAULT 1 CHECK (pack_size_units > 0),
      reorder_point_units INTEGER NOT NULL DEFAULT 0,
      reorder_qty_units   INTEGER NOT NULL DEFAULT 0,
      on_hand_units       INTEGER NOT NULL DEFAULT 0,
      tax_deductible      INTEGER NOT NULL DEFAULT 0 CHECK (tax_deductible IN (0, 1)),
      created_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      UNIQUE (book_id, sku_or_code)
    );

    CREATE TABLE IF NOT EXISTS stock_batches (
      id                 INTEGER PRIMARY KEY AUTOINCREMENT,
      consumable_item_id INTEGER NOT NULL REFERENCES stock_consumable_items(id) ON DELETE CASCADE,
      batch_code         TEXT NOT NULL DEFAULT '',
      received_date      TEXT NOT NULL,
      expiry_date        TEXT,
      expiry_type        TEXT NOT NULL DEFAULT 'BEST_BEFORE' CHECK (expiry_type IN ('EXPIRY', 'USE_BY', 'BEST_BEFORE')),
      units_received     INTEGER NOT NULL DEFAULT 0,
      units_remaining    INTEGER NOT NULL DEFAULT 0,
      total_cost_cents   INTEGER NOT NULL DEFAULT 0,
      unit_cost_microcents INTEGER NOT NULL DEFAULT 0,
      created_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );

    CREATE TABLE IF NOT EXISTS stock_consumable_movements (
      id                 INTEGER PRIMARY KEY AUTOINCREMENT,
      consumable_item_id INTEGER NOT NULL REFERENCES stock_consumable_items(id) ON DELETE CASCADE,
      batch_id           INTEGER REFERENCES stock_batches(id) ON DELETE SET NULL,
      movement_type      TEXT NOT NULL CHECK (movement_type IN ('PURCHASE_IN', 'CONSUME_OUT', 'WASTE_OR_SPOILAGE', 'STOCKTAKE_ADJ')),
      units_delta        INTEGER NOT NULL,
      value_cents        INTEGER NOT NULL DEFAULT 0,
      movement_date      TEXT NOT NULL,
      notes              TEXT NOT NULL DEFAULT '',
      created_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );

    CREATE TABLE IF NOT EXISTS stock_outbox (
      id               INTEGER PRIMARY KEY AUTOINCREMENT,
      idempotency_key  TEXT NOT NULL UNIQUE,
      event_type       TEXT NOT NULL,
      aggregate_id     INTEGER NOT NULL,
      effective_date   TEXT NOT NULL,
      payload_json     TEXT NOT NULL,
      status           TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'posted', 'failed', 'dead_letter')),
      journal_entry_id INTEGER,
      created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );
  `);
  const movementColumns = new Set(db.prepare('PRAGMA table_info(inventory_movements)').all().map((column) => column.name));
  if (!movementColumns.has('posting_status')) {
    // Existing rows already have a committed Books journal on the old path.
    db.exec("ALTER TABLE inventory_movements ADD COLUMN posting_status TEXT NOT NULL DEFAULT 'posted' CHECK (posting_status IN ('pending', 'posted', 'dead_letter'))");
  }
  if (!movementColumns.has('costing_before_json')) {
    db.exec('ALTER TABLE inventory_movements ADD COLUMN costing_before_json TEXT');
  }
  if (!movementColumns.has('costing_after_json')) {
    db.exec('ALTER TABLE inventory_movements ADD COLUMN costing_after_json TEXT');
  }
  if (!movementColumns.has('replay_facts_json')) {
    db.exec('ALTER TABLE inventory_movements ADD COLUMN replay_facts_json TEXT');
  }
  db.exec(`
    CREATE TRIGGER IF NOT EXISTS trg_stock_inventory_items_costing_method_immutable
    BEFORE UPDATE OF costing_method ON inventory_items
    WHEN NEW.costing_method IS NOT OLD.costing_method
    BEGIN
      SELECT RAISE(ABORT, 'Stock inventory item costing method is immutable.');
    END;
    CREATE TRIGGER IF NOT EXISTS trg_stock_inventory_costing_snapshots_immutable
    BEFORE UPDATE OF costing_before_json, costing_after_json ON inventory_movements
    WHEN OLD.costing_before_json IS NOT NULL OR OLD.costing_after_json IS NOT NULL
    BEGIN
      SELECT RAISE(ABORT, 'Stock movement costing snapshots are immutable.');
    END;
    DROP TRIGGER IF EXISTS trg_stock_inventory_movements_business_fields_immutable;
    CREATE TRIGGER IF NOT EXISTS trg_stock_inventory_movements_business_fields_immutable
    BEFORE UPDATE OF item_id, ledger_id, movement_type, movement_date, quantity_delta,
      unit_cost_cents, total_cost_cents, costing_before_json, costing_after_json,
      replay_facts_json, notes, created_by_username, created_at ON inventory_movements
    BEGIN
      SELECT RAISE(ABORT, 'Stock movement business facts are immutable.');
    END;
    CREATE TRIGGER IF NOT EXISTS trg_stock_inventory_movements_no_delete
    BEFORE DELETE ON inventory_movements
    BEGIN
      SELECT RAISE(ABORT, 'Stock movement history is append-only.');
    END;
    CREATE TRIGGER IF NOT EXISTS trg_stock_inventory_fifo_layers_scope
    BEFORE INSERT ON stock_inventory_fifo_layers
    WHEN NOT EXISTS (
      SELECT 1 FROM inventory_movements m
      WHERE m.id = NEW.source_movement_id
        AND m.item_id = NEW.item_id AND m.ledger_id = NEW.ledger_id
        AND m.quantity_delta > 0
    )
    BEGIN
      SELECT RAISE(ABORT, 'Stock FIFO receipt layer must reference a positive source movement for the same item and ledger.');
    END;
    CREATE TRIGGER IF NOT EXISTS trg_stock_inventory_fifo_allocations_scope
    BEFORE INSERT ON stock_inventory_fifo_allocations
    WHEN NOT EXISTS (
      SELECT 1 FROM inventory_movements m
      WHERE m.id = NEW.issue_movement_id
        AND m.item_id = NEW.item_id AND m.ledger_id = NEW.ledger_id
        AND m.quantity_delta < 0
    ) OR NOT EXISTS (
      SELECT 1 FROM stock_inventory_fifo_layers l
      WHERE l.layer_id = NEW.layer_id
        AND l.item_id = NEW.item_id AND l.ledger_id = NEW.ledger_id
    )
    BEGIN
      SELECT RAISE(ABORT, 'Stock FIFO allocation must link an issue and receipt layer for the same item and ledger.');
    END;
    CREATE TRIGGER IF NOT EXISTS trg_stock_inventory_fifo_layers_no_update
    BEFORE UPDATE ON stock_inventory_fifo_layers
    BEGIN
      SELECT RAISE(ABORT, 'Stock FIFO receipt-layer facts are immutable.');
    END;
    CREATE TRIGGER IF NOT EXISTS trg_stock_inventory_fifo_layers_no_delete
    BEFORE DELETE ON stock_inventory_fifo_layers
    BEGIN
      SELECT RAISE(ABORT, 'Stock FIFO receipt-layer history is append-only.');
    END;
    CREATE TRIGGER IF NOT EXISTS trg_stock_inventory_fifo_allocations_no_update
    BEFORE UPDATE ON stock_inventory_fifo_allocations
    BEGIN
      SELECT RAISE(ABORT, 'Stock FIFO issue allocations are immutable.');
    END;
    CREATE TRIGGER IF NOT EXISTS trg_stock_inventory_fifo_allocations_no_delete
    BEFORE DELETE ON stock_inventory_fifo_allocations
    BEGIN
      SELECT RAISE(ABORT, 'Stock FIFO allocation history is append-only.');
    END;
    CREATE TRIGGER IF NOT EXISTS trg_stock_inventory_corrections_identity_immutable
    BEFORE UPDATE OF ledger_id, original_movement_id, original_outbox_event_id,
      original_ledger_event_id, original_journal_entry_id, compensating_movement_id,
      compensating_outbox_event_id, request_key, request_payload_hash, reason,
      created_by_username, created_at ON stock_inventory_movement_corrections
    BEGIN
      SELECT RAISE(ABORT, 'Stock movement correction identity is immutable.');
    END;
    CREATE TRIGGER IF NOT EXISTS trg_stock_inventory_corrections_no_delete
    BEFORE DELETE ON stock_inventory_movement_corrections
    BEGIN
      SELECT RAISE(ABORT, 'Stock movement correction history is append-only.');
    END;
    DROP TRIGGER IF EXISTS trg_stock_inventory_outbox_facts_immutable;
    CREATE TRIGGER trg_stock_inventory_outbox_facts_immutable
    BEFORE UPDATE OF idempotency_key, request_key, request_payload_hash, event_type,
      entity_id, ledger_id, aggregate_id, effective_date, external_ref, description,
      payload_json, initiating_provenance_json, created_at ON stock_inventory_outbox
    WHEN NEW.idempotency_key IS NOT OLD.idempotency_key
      OR NEW.request_key IS NOT OLD.request_key
      OR NEW.request_payload_hash IS NOT OLD.request_payload_hash
      OR NEW.event_type IS NOT OLD.event_type
      OR NEW.entity_id IS NOT OLD.entity_id
      OR NEW.ledger_id IS NOT OLD.ledger_id
      OR NEW.aggregate_id IS NOT OLD.aggregate_id
      OR NEW.effective_date IS NOT OLD.effective_date
      OR NEW.external_ref IS NOT OLD.external_ref
      OR NEW.description IS NOT OLD.description
      OR NEW.payload_json IS NOT OLD.payload_json
      OR (OLD.initiating_provenance_json IS NOT NULL
        AND OLD.initiating_provenance_json <> ''
        AND NEW.initiating_provenance_json IS NOT OLD.initiating_provenance_json)
      OR NEW.created_at IS NOT OLD.created_at
    BEGIN
      SELECT RAISE(ABORT, 'Stock inventory outbox facts and initiating provenance are immutable.');
    END;
    CREATE TRIGGER IF NOT EXISTS trg_stock_inventory_outbox_no_delete
    BEFORE DELETE ON stock_inventory_outbox
    BEGIN
      SELECT RAISE(ABORT, 'Stock inventory outbox history is append-only.');
    END;

    CREATE TABLE IF NOT EXISTS stock_payables_receipt_outbox (
      id                    INTEGER PRIMARY KEY AUTOINCREMENT,
      idempotency_key       TEXT NOT NULL UNIQUE,
      event_type            TEXT NOT NULL CHECK (event_type IN ('STOCK_GOODS_RECEIPT_CONFIRMED', 'STOCK_GOODS_RECEIPT_RETURNED')),
      entity_id             TEXT NOT NULL DEFAULT 'default',
      ledger_id             INTEGER NOT NULL DEFAULT 1,
      book_id               TEXT NOT NULL DEFAULT 'default',
      supplier_id           INTEGER NOT NULL,
      purchase_order_id     INTEGER NOT NULL,
      po_number             TEXT NOT NULL,
      receipt_number        TEXT NOT NULL,
      stock_movement_id     INTEGER NOT NULL,
      sku                   TEXT NOT NULL,
      accepted_quantity     REAL NOT NULL DEFAULT 0,
      rejected_quantity     REAL NOT NULL DEFAULT 0,
      uom                   TEXT NOT NULL DEFAULT 'EA',
      warehouse_code        TEXT NOT NULL DEFAULT 'MAIN',
      unit_cost_cents       INTEGER NOT NULL DEFAULT 0,
      landed_cost_cents     INTEGER NOT NULL DEFAULT 0,
      confirmed_value_cents INTEGER NOT NULL DEFAULT 0,
      inspection_status     TEXT NOT NULL DEFAULT 'PASSED' CHECK (inspection_status IN ('PASSED', 'PARTIAL_REJECT', 'HOLD')),
      effective_date        TEXT NOT NULL,
      payload_json          TEXT NOT NULL,
      payload_sha256        TEXT NOT NULL,
      trace_context_json    TEXT,
      status                TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'delivered', 'failed', 'dead_letter')),
      attempts              INTEGER NOT NULL DEFAULT 0,
      payables_receipt_id   INTEGER,
      last_error            TEXT NOT NULL DEFAULT '',
      delivered_at          TEXT,
      created_at            TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );
    CREATE INDEX IF NOT EXISTS idx_stock_payables_receipt_outbox_status
      ON stock_payables_receipt_outbox(status, id);
    CREATE TRIGGER IF NOT EXISTS trg_stock_payables_receipt_outbox_no_delete
    BEFORE DELETE ON stock_payables_receipt_outbox
    BEGIN
      SELECT RAISE(ABORT, 'Stock-Payables receipt outbox is append-only.');
    END;

    CREATE TABLE IF NOT EXISTS stock_project_material_requests (
      id                INTEGER PRIMARY KEY AUTOINCREMENT,
      idempotency_key   TEXT NOT NULL UNIQUE,
      project_request_id INTEGER NOT NULL UNIQUE,
      project_id        INTEGER NOT NULL,
      wbs_element_id    INTEGER NOT NULL,
      project_code      TEXT NOT NULL,
      wbs_code          TEXT NOT NULL,
      entity_id         TEXT NOT NULL DEFAULT 'default',
      book_id           TEXT NOT NULL DEFAULT 'default',
      ledger_id         INTEGER NOT NULL DEFAULT 1,
      required_date     TEXT NOT NULL,
      description       TEXT NOT NULL DEFAULT '',
      payload_sha256    TEXT NOT NULL,
      status            TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'CANCELLED')),
      received_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      created_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );
    CREATE TABLE IF NOT EXISTS stock_project_material_request_lines (
      id               INTEGER PRIMARY KEY AUTOINCREMENT,
      request_id       INTEGER NOT NULL REFERENCES stock_project_material_requests(id) ON DELETE CASCADE,
      line_no          INTEGER NOT NULL,
      sku              TEXT NOT NULL,
      quantity         REAL NOT NULL CHECK (quantity > 0),
      issued_quantity  REAL NOT NULL DEFAULT 0,
      returned_quantity REAL NOT NULL DEFAULT 0,
      uom              TEXT NOT NULL DEFAULT 'EA',
      warehouse_code   TEXT NOT NULL DEFAULT 'MAIN',
      description      TEXT NOT NULL DEFAULT '',
      UNIQUE (request_id, line_no),
      UNIQUE (request_id, sku)
    );
    CREATE TABLE IF NOT EXISTS stock_project_material_attributions (
      id                        INTEGER PRIMARY KEY AUTOINCREMENT,
      idempotency_key           TEXT NOT NULL UNIQUE,
      source_allocation_id      TEXT NOT NULL UNIQUE,
      event_type                TEXT NOT NULL CHECK (event_type IN ('STOCK_PROJECT_MATERIAL_ISSUED', 'STOCK_PROJECT_MATERIAL_RETURNED')),
      stock_request_id          INTEGER NOT NULL REFERENCES stock_project_material_requests(id) ON DELETE RESTRICT,
      project_request_id        INTEGER NOT NULL,
      stock_request_line_id     INTEGER NOT NULL REFERENCES stock_project_material_request_lines(id) ON DELETE RESTRICT,
      project_id                INTEGER NOT NULL,
      wbs_element_id            INTEGER NOT NULL,
      project_code              TEXT NOT NULL,
      wbs_code                  TEXT NOT NULL,
      entity_id                 TEXT NOT NULL DEFAULT 'default',
      book_id                   TEXT NOT NULL DEFAULT 'default',
      ledger_id                 INTEGER NOT NULL DEFAULT 1,
      stock_movement_id         INTEGER NOT NULL UNIQUE REFERENCES inventory_movements(id) ON DELETE RESTRICT,
      original_movement_id      INTEGER,
      original_attribution_id   INTEGER,
      stock_item_id             INTEGER NOT NULL,
      sku                       TEXT NOT NULL,
      quantity                  REAL NOT NULL CHECK (quantity > 0),
      unit_cost_cents           INTEGER NOT NULL CHECK (unit_cost_cents >= 0),
      amount_cents              INTEGER NOT NULL CHECK (amount_cents > 0),
      costing_method            TEXT NOT NULL,
      currency                  TEXT NOT NULL DEFAULT 'AUD',
      warehouse_code            TEXT NOT NULL,
      effective_date            TEXT NOT NULL,
      reason                    TEXT NOT NULL DEFAULT '',
      status                    TEXT NOT NULL DEFAULT 'pending'
                                  CHECK (status IN ('pending', 'failed', 'dead_letter', 'delivered')),
      attempts                  INTEGER NOT NULL DEFAULT 0,
      last_error                TEXT NOT NULL DEFAULT '',
      source_books_event_id     INTEGER,
      journal_entry_id          INTEGER,
      project_cost_entry_id     INTEGER,
      project_cost_outbox_event_id INTEGER,
      delivered_at              TEXT,
      created_at                TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );
    CREATE INDEX IF NOT EXISTS idx_stock_project_material_attributions_status
      ON stock_project_material_attributions(status, id);
  `);
}

export function openStockDatabase(dbPath) {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  if (dbPath !== ':memory:') {
    db.exec('PRAGMA journal_mode = WAL;');
  }
  ensureStockAppSchema(db);
  const receiptCols = new Set(db.prepare('PRAGMA table_info(stock_payables_receipt_outbox)').all().map((c) => c.name));
  if (!receiptCols.has('trace_context_json')) db.exec('ALTER TABLE stock_payables_receipt_outbox ADD COLUMN trace_context_json TEXT');
  return db;
}
