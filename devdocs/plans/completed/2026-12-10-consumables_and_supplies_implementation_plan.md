# Entry.Stock — Consumables & Supplies Implementation Plan (`BUSINESS` & `PERSONAL`)

<!-- lifecycle-metadata -->
> **Status:** `Implemented`
> **Owner:** entry.stock
> **Updated:** 2026-12-14
> **Roadmap Stage:** Wave 3 / Layer 3 (Inventory & Supplies — Implemented in `apps/stock/consumables.js` & `apps/stock/app.js`)
> **Linked Issues:** #28, #68

> **Objective:** Add first-class support for **Consumables and Supplies** (such as packaging bags, rubber bands, water conditioners, printer toner/ink, and shop/office supplies in `BUSINESS`, and groceries, canned goods, pantry staples, household supplies, and IT/gear consumables in `PERSONAL`) inside **`Entry.Stock`** and the **Catalog / Item Master**, with tailored `BUSINESS` and `PERSONAL` interfaces over a single shared backend and `Entry.Books` ledger integration.
>
> **Shared Operational Truth:** Both business operators (e.g., tight-margin retail/fish shops) and personal users care deeply about **"what am I running low on?"** and **"what's expiring soon?"**. Low-stock/reorder thresholds and expiry/use-by/shelf-life tracking are **core shared engine capabilities** for both profiles—not a personal-only feature—while presentation, margin/cost analytics, tax/GST/FBT controls, and governance adapt to `book_profile` (`BUSINESS` | `PERSONAL`).

## 1. Architectural Placement & Domain Boundaries

### 1.1 Why Consumables Belong in `Entry.Stock` (Not a Separate Module or Fixed Assets)

* **Depletion vs. Capitalization:** Consumables are used up, consumed in batches, or depleted per transaction/period rather than depreciated over multi-year useful lives as capital assets (`Entry.Assets`).
* **Unified Stock & Inventory Engine:** Rather than splitting "stock" (quantities, packs, stocktakes, reorder points) from "inventory" (valuation, FIFO / weighted-average costing, write-downs), `Entry.Stock` tracks both **physical quantities/lots** and **inventory valuation** using item classification (`item_class`: `RESALE` | `CONSUMABLE` | `MATERIAL`).
* **Clear System Ownership:**
  * **Catalog / Item Master** defines reusable templates, item classes (`CONSUMABLE`), unit-of-measure (UoM) pack conversions (e.g., `1 box = 500 rubber bands`, `1 carton = 24 tins`), default reorder thresholds, shelf-life/expiry defaults, and tax/category mappings.
  * **`Entry.Stock`** owns on-hand quantities, pack-to-unit conversions, batch/lot & expiry dates, low-stock/reorder alerts, usage/consumption logs, stocktakes, and shrinkage/spoilage adjustments.
  * **`Entry.Books`** owns Chart of Accounts balances, double-entry postings, period locks, and financial statements—receiving idempotent events (`Idempotency-Key`, `X-Request-Id`) from `Entry.Stock`.

### 1.2 Shared Capabilities Across `BUSINESS` and `PERSONAL`

Both `BUSINESS` and `PERSONAL` books share the exact same underlying engine for:

1. **Low-Stock & Reorder Monitoring ("What am I running low on?"):**
   * Configurable reorder point (`reorder_point_units`) and target restock quantity (`reorder_qty_units`) per item/location.
   * Real-time **Low Stock / Running Low** queue showing current on-hand units, pack equivalents, burn rate / days of cover, and quick restock/order actions.
2. **Expiry & Shelf-Life Monitoring ("What's expiring soon?"):**
   * Optional batch/lot tracking with `expiry_date` / `best_before_date` / `use_by_date` (for perishable groceries/canned goods, water treatments/chemicals, adhesives/toner, or dated supplies).
   * Configurable look-ahead window (e.g., expiring within `7`, `14`, or `30` days) plus expired/past-due items so users can prioritize use/markdown or record spoilage/write-offs before waste compounds.
3. **Pack-to-Unit & Consumption Tracking:**
   * Buy in packs/boxes/cases/cartons (`pack_size`), track/consume in single units or packs, log normal usage/consumption, and record waste/damage/shrinkage separately from normal consumption.
4. **Immutable Ledger & Reversal Support:**
   * Every financially posted purchase, consumption batch, or write-off/spoilage event links to an `Entry.Books` journal entry and supports linked reversals when corrected.

## 2. `BUSINESS` vs. `PERSONAL` Experience Design

While low-stock alerts, expiry tracking, and pack/unit math are shared, each `book_profile` presents the workflows that match its user's reality—plus the `show_accounting_details` escape hatch:

### 2.1 `BUSINESS` UI (Tight-Margin Retail, Workshops, Clinics & Offices)

* **Mental Model:** Cost control, unit/pack margin protection, shrinkage visibility, reorder discipline, and tax/GST compliance.
* **Key Workflows:**
  * **Consumables & Supplies Dashboard:** Highlights **Running Low** items (with suggested order quantities to hit target stock), **Expiring Soon** batches/supplies, and **Period Consumable Spend vs. Budget**.
  * **Granular Unit & Pack Tracking:** Tracks items down to individual bags, rubber bands, cable ties, labels, water conditioners, or toner cartridges while allowing bulk pack purchasing (e.g., buying `10 x 1,000-pack` bags) and automatic conversion to unit cost.
  * **Shrinkage, Waste & Margin Impact:** Separates normal operational consumption from damaged/spilled/expired write-offs so tight-margin operators (such as live-fish or specialty shops) can spot cost leaks immediately.
  * **Accounting & Tax Integration:** Supports GST/tax-inclusive or tax-exclusive capture, expense vs. overhead/COGS-allocation mappings in `Entry.Books`, and full journal/account visibility.

### 2.2 `PERSONAL` UI (Household, Pantry, IT & Personal Gear)

* **Mental Model:** Everyday household readiness, avoiding wasted food/money, and keeping personal/home-office supplies stocked—without enterprise jargon.
* **Key Workflows:**
  * **Pantry, Household & Gear View:** Groups personal consumables into friendly views (e.g., *Groceries & Canned Goods*, *Household & Cleaning*, *IT & Printer/Tech Supplies*) while keeping the exact same **Running Low** and **Expiring Soon** alerts front and center.
  * **Quick Check-In / Use-Out:** Simple actions to add groceries/supplies after a shop or mark items used/opened/discarded, with optional best-before/expiry dates for pantry/canned items and low-stock thresholds for staples.
  * **Optional Tax / Deductible Tagging:** Simple toggle for work-from-home or deductible supplies when relevant, with full double-entry journal lines and GL account codes available whenever `show_accounting_details = 1`.

## 3. Core Data Model & `Entry.Books` Event Contract

### 3.1 Schema Additions (`Entry.Stock` & Catalog)

| Table | Key Columns & Purpose | 
| ----- | ----- | 
| `catalog_items` (extended) | `id`, `book_id`, `sku_or_code`, `name`, `item_class` (`RESALE` | 
| `stock_batches` | `id`, `book_id`, `catalog_item_id`, `location_id`, `batch_code`, `received_date`, `expiry_date`, `expiry_type` (`EXPIRY` | 
| `stock_movements` | `id`, `book_id`, `catalog_item_id`, `batch_id`, `location_id`, `movement_type` (`PURCHASE_IN` | 
| `stock_outbox` | `id`, `idempotency_key`, `request_id`, `event_type`, `aggregate_id`, `effective_date`, `payload_json`, `dispatched_at`, `journal_entry_id`, `books_ack_status`, `error_message`. | 

### 3.2 `Entry.Books` Ledger Events

| Event Type | Trigger in `Entry.Stock` | Accounting Effect in `Entry.Books` | 
| ----- | ----- | ----- | 
| `STOCK_CONSUMABLE_PURCHASED` | Purchase/restock of consumables recorded (`PURCHASE_IN`) | Debit Consumable/Supply Stock or Expense (per book policy) + GST/Tax credit; credit Cash/AP/Clearing (`Idempotency-Key` enforced). | 
| `STOCK_CONSUMABLE_CONSUMED` | Usage/issue batch confirmed (`CONSUME_OUT`) | Debit Expense / Overhead / Cost Center (or Personal Category); credit Consumable Stock / Clearing. | 
| `STOCK_CONSUMABLE_ADJUSTED` | Stocktake variance, damage, or expiry spoilage (`WASTE_OR_SPOILAGE` / `STOCKTAKE_ADJ`) | Post variance/spoilage/write-off to designated expense/shrinkage account and adjust stock carrying value. | 
| `STOCK_MOVEMENT_REVERSED` | User reverses an erroneous stock receipt, consumption, or write-off | Emit linked reversal journal entry in `Entry.Books` and mark original movement as `REVERSED` with actor, timestamp, and reason code. | 

## 4. Phased Implementation Roadmap

### Phase 1: Schema, Low-Stock & Expiry Alert Engine
* Extend `catalog_items` with `item_class = 'CONSUMABLE'`, unit/pack fields, `reorder_point_units`, `reorder_qty_units`, and shelf-life defaults.
* Add `stock_batches`, `stock_movements`, and `stock_outbox` tables and helper services.
* Implement shared query/alert services for **Running Low** (`on_hand_units <= reorder_point_units`) and **Expiring Soon** (`expiry_date` within configurable horizon or past due) for both `BUSINESS` and `PERSONAL` books.

### Phase 2: `Entry.Books` Outbox & Reversal Integration
* Wire `STOCK_CONSUMABLE_PURCHASED`, `STOCK_CONSUMABLE_CONSUMED`, `STOCK_CONSUMABLE_ADJUSTED`, and `STOCK_MOVEMENT_REVERSED` to `POST /api/v1/ledger-events` with `Idempotency-Key`, `X-Request-Id`, and verified `journalEntryId` tracking.
* Enforce `MULTI_USER_SOD`, `SOLE_TRADER` self-attestation, and `PERSONAL_BOOK` (`BOOK_OWNER`) governance rules consistently with the rest of `Entry.ERP`.

### Phase 3: Dual-UI Views (`BUSINESS` & `PERSONAL`) & Tutorials
* Build the `BUSINESS` Consumables & Supplies view (unit/pack cost, reorder/restock queue, expiry/batch alerts, shrinkage/waste tracking, and GL/tax controls).
* Build the `PERSONAL` Pantry, Household & Gear view (running-low & expiring-soon alerts, quick restock/use/discard actions, optional deductible flag, and `show_accounting_details` toggle).
* Update documentation and both the **Mazo** (`BUSINESS`) and **Personal Finances** (`PERSONAL`) tutorials to include consumable workflows.

## 5. Acceptance Criteria

* \[ \] Consumables (`item_class = 'CONSUMABLE'`) live inside `Entry.Stock` and the Catalog master without creating a separate module or treating low-cost supplies as fixed assets.
* \[ \] Both `BUSINESS` and `PERSONAL` books surface **Running Low** and **Expiring Soon** alerts using the same underlying batch and reorder threshold engine.
* \[ \] Pack-to-unit conversions (e.g., multi-unit packs/boxes/cartons to individual units/doses) calculate unit costs and quantities accurately in integer cents.
* \[ \] Purchases, consumption/usage, spoilage/shrinkage write-offs, and linked reversals post idempotently to `Entry.Books` with verified `journalEntryId`s and full audit attribution.
* \[ \] `BUSINESS` and `PERSONAL` UIs present profile-appropriate terminology and workflows while preserving full feature access via `show_accounting_details`.