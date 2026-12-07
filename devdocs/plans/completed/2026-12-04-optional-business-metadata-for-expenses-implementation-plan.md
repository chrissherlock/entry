# Optional Business / Merchant Metadata for Expenses — Implementation Plan

## 1. Objective & Problem Statement

When recording personal and household expenses in `entry`—such as groceries, takeaways/fast food, utilities, transport, or insurance—knowing **which business or vendor** was paid is often useful alongside **what type of expense** it is in the Chart of Accounts (`5xxx`).

However, creating a separate expense account for every shop, restaurant, or service provider would bloat the Chart of Accounts. Adding **optional business/merchant metadata** to expense entries/lines gives you:

* Clean expense categories by account (`5110 Electricity`, `5310 Groceries`, `5610 Takeaways & Fast Food`, etc.), and

* Optional vendor tracking (`merchant_name`, `merchant_category`, `receipt_ref`) to look up past merchants and review spending by business without slowing down routine entry.

## 2. Core Design Principles

1. **Strictly Optional by Default:** All business/merchant fields default to `NULL` and are never required to create or update a journal entry.

2. **Non-Destructive Schema Upgrades:** Per-system SQLite databases upgrade safely via idempotent column checks (`PRAGMA table_info(...)`) without altering existing ledger entries or balances.

3. **Separation of Category & Vendor:** The Chart of Accounts continues to represent accounting classification (`Asset`, `Liability`, `Equity`, `Income`, `Expense`), while business details sit in metadata fields rather than proliferating `5xxx` accounts.

4. **Consistent Normalization:** Blank/whitespace-only inputs normalize to `NULL` so reports and merchant lists stay clean and predictable.

## 3. Data Model & Schema Design

Add nullable metadata columns to the journal entry/line storage in each per-system SQLite database.

### Placement Decision: `entry_lines` vs. `entries`

* **Recommended (`entry_lines`):** Storing merchant metadata on `entry_lines` supports both single-vendor entries and split entries (for example, one supermarket receipt split across `5310 Groceries` and `5320 Household Supplies`, or a combined order with distinct line items).

* **Alternative (`entries` header):** If entries are almost always single-merchant, storing fields on `entries` is simpler—just ensure reporting queries join/read consistently from a single authoritative source.

### Suggested Nullable Columns

* `merchant_name TEXT DEFAULT NULL` — Trimmed business/merchant name (e.g., `Woolworths`, `Crust Gourmet Pizza`, `AGL`).

* `merchant_category TEXT DEFAULT NULL` — Optional broad vendor type (e.g., `Supermarket`, `Takeaway`, `Utility`, `Transport`, `Insurance`).

* `receipt_ref TEXT DEFAULT NULL` — Optional receipt number, order ID, or invoice reference.

## 4. Backend Model, API & Query Requirements

1. **Input Normalization:**

   * Trim leading/trailing whitespace on `merchant_name`, `merchant_category`, and `receipt_ref`.

   * Convert empty strings (`""`) or whitespace-only strings to `null`.

   * Accept camelCase or snake_case payloads (`merchantName` / `merchant_name`, `merchantCategory` / `merchant_category`, `receiptRef` / `receipt_ref`) if used across routes/controllers.

2. **Entry Create & Update Flows:**

   * Persist optional metadata on insert and update without breaking existing payloads that omit these fields.

   * Return the normalized metadata fields in entry read/detail responses.

3. **Merchant Suggestions & Spend-by-Business Queries:**

   * **Merchant suggestions query:** Return distinct non-null `merchant_name` values (ordered by usage count / most recent use, with optional prefix filtering) to power form autocomplete/suggestions.

   * **Expenses by business query:** Aggregate expense account (`5xxx`) net activity grouped by `COALESCE(merchant_name, 'Unspecified Business')` over optional date ranges or account filters.

## 5. User Interface & Reporting Experience

1. **Journal / Expense Form:**

   * Add an optional **Business / Merchant** input paired with a `<datalist>` or suggestion list of previously used business names.

   * Keep **Merchant Category** and **Receipt / Reference** inside a collapsible/optional detail section so quick entries stay clean and fast.

2. **Journal & Expense Lists:**

   * Display a subtle business label/badge and optional receipt reference when present, while keeping entries without business metadata uncluttered.

3. **Expense Breakdown / Report View:**

   * Allow grouping or filtering expense totals **by Business** alongside the existing **by Account** breakdown.

## 6. Phased Implementation Roadmap

### Phase 1: Schema Migration & Model Layer

* Add `PRAGMA table_info(...)` check and `ALTER TABLE` statements for `merchant_name`, `merchant_category`, and `receipt_ref` during per-system database initialization.

* Update entry creation, retrieval, and update model functions to normalize and persist the optional fields.

* Implement helper queries for merchant suggestions and expense totals grouped by business.

### Phase 2: API & Frontend UI

* Wire optional business metadata fields through backend routes/controllers.

* Add the optional `Business / Merchant` input (with suggestions) and collapsible additional metadata fields on the journal/expense form.

* Surface business metadata on entry rows/details and add a **By Business** expense summary option.

### Phase 3: Testing & Verification

* Add tests verifying:

  * Creating/updating entries with and without business metadata

  * Trimming and converting blank strings to `null`

  * Merchant suggestion ordering/filtering

  * Spend-by-business aggregation across expense accounts (`5xxx`)

* Smoke-test on a personal test system before entering live opening balances and daily expenses.