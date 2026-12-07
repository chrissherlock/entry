# Tax-Deductible Giving & Donations — Implementation Plan

## 1. Objective & Problem Statement

When recording personal giving and charitable donations in `entry`—such as church offerings (`5710 Church Giving`), tax-deductible gifts to endorsed Deductible Gift Recipients (`5720 Charitable Donations (DGR)`), and non-deductible appeals or gifts (`5730 Other Gifts & Appeals`)—tax time requires clear, reliable records that separate deductible gifts from non-deductible giving.

In Australia (ATO rules), a gift or donation is generally only claimable as a tax deduction when:
* It is made to an endorsed **Deductible Gift Recipient (DGR)** (or specific DGR fund/entity),
* It is genuinely a gift (not a purchase of goods, raffle ticket, event ticket, or payment for services where you receive a material benefit in return),
* It meets ATO rules for the gift type (such as money or eligible property), and
* You hold appropriate **receipt / gift documentation** (and record the gift in the **Australian financial year**, 1 July – 30 June, in which it is paid/made).

Adding dedicated support for tax-deductible giving in `entry` gives you:
* Clear separation between **tax-deductible (DGR) donations**, **church giving**, and **non-deductible gifts/appeals**,
* Structured **receipt / DGR metadata** (recipient name, receipt/reference number, financial year, and deductible status) without cluttering everyday non-giving entries, and
* A **Tax-Deductible Giving Summary / Report** by Australian financial year (1 July – 30 June) and recipient.

---

## 2. Core Design Principles

1. **Non-Destructive & Opt-In:** Giving-specific fields default to `NULL` / non-applicable on regular expenses and only surface when entering giving/donation accounts (or via an optional giving details toggle).
2. **Accurate Tax Treatment (Not Tax Advice):** The app helps organize records, receipts, and financial-year totals (`1 Jul` – `30 Jun`), while reminding you to verify DGR endorsement status and gift eligibility against ATO rules or with your tax agent.
3. **Works Alongside Optional Business/Merchant Metadata:** Recipient names and receipt references (`merchant_name`, `receipt_ref`) align cleanly with the expense business/merchant metadata design so charities and churches don't require separate accounts each.
4. **Australian Financial Year Alignment:** Reporting groups and filters deductible giving by the Australian financial year (`FY YYYY–YY`, running `1 July` to `30 June`) as well as custom date ranges.

---

## 3. Chart of Accounts & Data Model Design

### Chart of Accounts Alignment (`57xx`)

* `5710` **Church Giving** — Regular offerings, tithes, and general church giving (typically non-DGR unless a specific sub-fund is DGR-endorsed).
* `5720` **Charitable Donations (DGR)** — Gifts and donations to ATO-endorsed DGR charities/funds where you hold a receipt.
* `5730` **Other Gifts & Appeals** — Non-DGR appeals, community support, or personal gifts.

### Optional Database Columns (Per-System SQLite)

Add nullable giving-related columns on journal entry lines (`entry_lines`)—or entries—using safe idempotent `PRAGMA table_info(...)` checks during database initialization:

* `is_tax_deductible INTEGER DEFAULT NULL` (or `BOOLEAN` / `0` / `1` / `NULL`) — Flags whether the line/gift is intended/recorded as tax-deductible (`1` = yes/DGR, `0` = no/non-deductible, `NULL` = not marked/standard expense).
* `gift_receipt_ref TEXT DEFAULT NULL` (or reuse/pair with `receipt_ref`) — Receipt number, donation confirmation ID, or statement reference.
* `gift_notes TEXT DEFAULT NULL` — Optional note on DGR fund name, gift type (e.g., cash/bank transfer vs. property/in-kind), or receipt status (e.g., `"Receipt saved in Drive/email"`).

*(Note: If you already have `merchant_name` and `receipt_ref` from the business metadata plan, `merchant_name` holds the charity/church name and `receipt_ref` holds the receipt/reference ID, while `is_tax_deductible` and `gift_notes` add tax-specific clarity.)*

---

## 4. Backend Model, Calculation & Query Requirements

1. **Normalization & Defaults:**
   * Normalize `is_tax_deductible` cleanly (`true`/`1` -> `1`, `false`/`0` -> `0`, blank/omitted -> `null`).
   * Trim whitespace on `gift_receipt_ref` and `gift_notes`, converting empty strings (`""`) to `null`.
   * Default `is_tax_deductible` sensibly when creating an entry on `5720 Charitable Donations (DGR)` (e.g., suggest/default to `1` / tax-deductible unless marked otherwise), while keeping `5710` and `5730` defaulting to `0` or `null` unless explicitly flagged.

2. **Australian Financial Year Helper:**
   * Implement a helper that maps any transaction date (`YYYY-MM-DD`) to its Australian Financial Year (`FY`):
     * Dates from `YYYY-07-01` through `(YYYY+1)-06-30` belong to `FY YYYY–YY` (e.g., `2026-07-01` to `2027-06-30` is `FY 2026–27`).

3. **Tax-Deductible Giving Report Query:**
   * Aggregate net expense debits (minus any credits/refunds) for entries marked tax-deductible (`is_tax_deductible = 1`) or posted to `5720 Charitable Donations (DGR)` (configurable so you can inspect both strictly flagged items and account-level totals).
   * Group by:
     * **Australian Financial Year** (`1 July – 30 June`),
     * **Recipient / Organisation** (`COALESCE(merchant_name, description, 'Unspecified Recipient')`), and
     * **Receipt status** (highlighting any deductible entry missing a receipt reference or note).

---

## 5. User Interface & Reporting Experience

1. **Journal Entry Form:**
   * When an expense account in `57xx` (or `5720 Charitable Donations (DGR)`) is chosen, show a clean **Tax-Deductible / Receipt** toggle and optional receipt/note fields without adding visual clutter to everyday non-giving entries like groceries or fuel.
   * Allow quick entry of the **Charity / Church Name** (reusing merchant suggestions), **Receipt / Reference**, and a **Receipt Held** check/note.

2. **Journal & Ledger Views:**
   * Show a clear, lightweight badge (such as `DGR` / `Tax-Deductible`) and receipt indicator on qualifying giving entries so you can spot them at a glance.

3. **Tax-Time Giving Summary View:**
   * Provide a dedicated summary view or filter by **Australian Financial Year** showing:
     * Total tax-deductible donations for the selected FY (`1 Jul – 30 Jun`),
     * Breakdown by charity/organisation and individual donation lines (date, recipient, amount, receipt reference, and notes),
     * Separate totals for non-deductible giving (`5710` / `5730` / non-DGR items) so you don't accidentally mix them into your tax claim.

---

## 6. Phased Implementation Roadmap

### Phase 1: Schema Migration & FY / Giving Queries
* Add idempotent `PRAGMA table_info(...)` checks and `ALTER TABLE` statements for giving metadata fields (`is_tax_deductible`, `gift_receipt_ref`, `gift_notes`) during per-system database initialization.
* Add Australian Financial Year (`1 Jul – 30 Jun`) calculation and query helpers to summarize deductible donations by financial year and recipient.

### Phase 2: Entry Form, Validation & Giving Report UI
* Wire giving fields through entry create/update/read flows with proper normalization (`null` for blank values).
* Surface tax-deductible controls on giving/expense entries and add an Australian FY giving summary view with receipt reference visibility.

### Phase 3: Testing & Verification
* Add unit/integration tests for:
  * Australian Financial Year boundary dates (`30 June` vs. `1 July`),
  * Net totals when a donation has a reversal/refund or receipt reference,
  * Separation of DGR/tax-deductible giving from non-deductible church/other giving.
* Verify with sample entries on a test system before recording live donations.