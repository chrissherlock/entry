# Entry.ERP Discovery & Baseline Calibration Wizard Plan (V2)

> **Scope & Purpose:** This specification defines the shared, dual-profile **Discovery & Baseline Calibration Wizard** for **Entry.ERP**, supporting both `PERSONAL` (**Life & Household Mapper**) and `BUSINESS` (**Business Readiness & Financial Discovery**) book profiles on top of **Entry.Books** (`erp.books`) as the single financial source of truth and **Entry.Core** (`entry.core`) for shared governance, party access metadata, evidence storage pointers, and discovery provenance. It introduces an explicit **Sufficiency & Readiness Gate**, **Starter Cutover**, and **Post-Cutover Refinement Queue** so users neither start with blind opening guesses nor stall in endless pre-launch research.

---

## 1. Core Problem & Design Philosophy

Most households and small businesses do not begin bookkeeping with pristine opening balances, complete supplier/bill lists, or organized asset registers. Multi-month discovery is common when retrieving historical statements, confirming tax registrations, or waiting on banks/lenders—and without structured retrieval notes and document storage locations, users lose context between sessions. Traditional ERP setups fail in two opposite ways:
1. **Premature Cutover:** Forcing users to guess opening balances on day one, polluting the double-entry ledger with inaccurate numbers.
2. **Endless Perfectionism:** Leaving onboarding open-ended so users keep hunting for minor receipts or annual notices and never start recording real transactions.

**Solution:** Treat onboarding as a **stateful, pausable 30–90+ day Discovery & Observation phase** governed by an objective **Sufficiency & Readiness Gate**, backed by durable **access channels**, **document storage locations**, and **research provenance** in `entry.core`. Once core balances, primary cash flows, and essential recurring obligations meet the starter threshold, the system commits a clean **Starter Opening Baseline** into `Entry.Books` and carries any remaining unverified items forward into a **Post-Cutover Refinement Queue** while retaining all portal/contact/storage metadata in `entry.core` for ongoing operations.

---

## 2. Lifecycle State Machine

Books enter in `DISCOVERY` mode by default (`books.onboarding_state = 'DISCOVERY'`), while allowing experienced users with clean opening trial balances to skip straight to `LIVE`:

```text
[DISCOVERY] ──(Statements imported / observation started)──> [CALIBRATING]
     │                                                             │
     │ (Skip if ready)                                             ▼
     │                                                [SUFFICIENCY_EVALUATION]
     │                                                  ├─ Insufficient ──> Continue Research / Observation
     │                                                  └─ Sufficient / Override ──> [READY_FOR_CUTOVER]
     │                                                                                      │
     ▼                                                                                      ▼
  [LIVE] <──────────────────(Starter Cutover Commit + Refinement Queue)─────────────────────┘
```

| State | Behavior & Allowed Operations |
| :--- | :--- |
| **`DISCOVERY`** | Guided questionnaire, research checklist with retrieval provenance (`entry.core.baseline_items` & `baseline_research_logs`), party/access channel capture (`party_access_channels`), document storage mapping (`evidence_documents`), account/loan/lease discovery, and initial statement/CSV imports in staging. |
| **`CALIBRATING`** | Active observation window (default 60 days / 2 billing months, extendable for multi-month retrieval) where recurring merchants, cadences, habits, and consumables are detected and refined without ledger lock friction. |
| **`READY_FOR_CUTOVER`** | Sufficiency criteria met (or explicitly overridden with known gaps flagged); user reviews proposed opening balances, sinking funds, and starter budgets. |
| **`LIVE`** | Opening balances committed to `Entry.Books` and subledgers (`Entry.Treasury`, `Entry.Payables`, `Entry.Receivables`, `Entry.Stock`, `Entry.Assets`, `Entry.Lease`); unresolved items move to the **Post-Cutover Refinement Queue** and all party access channels & evidence pointers remain active in `entry.core`. |

---

## 3. Sufficiency & Readiness Gate ("Enough to Start")

To prevent open-ended stalling while protecting ledger integrity, the wizard continuously evaluates a **Readiness & Sufficiency Score** across four mandatory pillars and surfaces a transparent status banner (*Keep Observing*, *Research Required*, or *Ready for Starter Cutover*):

### 3.1 Readiness Pillars & Thresholds

| Pillar | What Is Checked | Minimum Threshold for Starter Cutover |
| :--- | :--- | :--- |
| **1. Core Cash & Liability Anchors** | Primary bank/offset accounts, credit cards, mortgages/loans, and active leases | **100% of active primary accounts** have a `VERIFIED` or explicitly flagged `PROVISIONAL` (`ESTIMATED`) opening balance and cutover date. |
| **2. Primary Income & Committed Outgoings** | Pay cycles, salary packaging/novated splits, housing/premises rent or mortgage, core utilities, and statutory obligations | **>= 85% of major recurring obligations** captured (with quarterly/annual bills assigned a cadence and sinking-fund rule). |
| **3. Observation Coverage** | Imported statement/transaction history across the observation window | **At least 1 full pay/billing cycle** observed (recommended **60 days** for mixed weekly/monthly household or shop rhythms), with uncategorized transactions below **10%**. |
| **4. Business-Specific Catch-Up (`BUSINESS` only)** | Mixed personal/owner drawings separated; known unpaid supplier bills (AP) and customer invoices (AR) logged | **0 untagged owner-drawing suspects** in staging; initial AP/AR open balances recorded or explicitly confirmed `$0`. |

### 3.2 Three Clear System Recommendations
1. **`KEEP_OBSERVING`:** Observation window is still early (e.g., < 1 full pay cycle) or variable spend (groceries, commute habits, shop consumables) has too few data points to form reliable averages.
2. **`RESEARCH_REQUIRED`:** One or more high-impact anchors (such as a mortgage/loan balance, novated packaging statement, BAS/GST status, or commercial lease schedule) are still marked `NEEDS_RESEARCH`. The wizard highlights the exact blocking items, their linked **access channels / phone numbers / portal hints**, and where to find them.
3. **`READY_FOR_CUTOVER`:** Core thresholds are satisfied. The user can commit **Starter Opening Balances** immediately—or continue observing if they want higher precision on seasonal bills.

### 3.3 "Start Now With Known Gaps" Override
- Users who have satisfied **Pillar 1 (Core Cash & Liability Anchors)** can invoke **"Start Bookkeeping Now"** even if minor bills, subscriptions, or secondary asset valuations remain `ESTIMATED` or `NEEDS_RESEARCH`.
- Any non-blocking gaps are tagged `PROVISIONAL_BASELINE` and placed automatically into the **Post-Cutover Refinement Queue**.

---

## 4. Shared Discovery Engine Capabilities & `entry.core` Integration

### 4.1 Pausable Task-Based Questionnaire & Multi-Month Research Provenance (`baseline_items` & `baseline_research_logs`)
Every discovery prompt maps to a `baseline_items` record in `entry.core` and supports three confidence states so users never feel forced to invent numbers:
- **`VERIFIED`:** Amount, frequency/cadence, next due date, and funding account confirmed against a source document (linked via `evidence_doc_id`).
- **`ESTIMATED`:** Working placeholder logged in integer cents (`amount_cents`) so cash-flow forecasts remain realistic, visually badged `ESTIMATED` until confirmed.
- **`NEEDS_RESEARCH`:** Generates a structured **Research To-Do Card** backed by `baseline_items` and append-only `baseline_research_logs` entries containing:
  - **Retrieval Provenance (`where_to_get_hint`):** Actionable instructions on where to retrieve the details (e.g., *"Search email for 'Rate Notice' or 'Tax Invoice'"*, *"Export last 12 months CSV from bank portal"*, *"Check employer salary packaging statement"*).
  - **Follow-Up & Blocking State (`blocking_reason`, `last_checked_at`, `next_followup_at`):** Tracks each outreach attempt (`PORTAL_LOGIN`, `PHONE_CALL`, `EMAIL_SENT`, `PHYSICAL_SEARCH`, `STATEMENT_IMPORT`), outcome (`STILL_WAITING`, `PARTIAL_INFO`, `DOCUMENT_FOUND`, `VERIFIED`), case reference numbers, and next follow-up date so multi-month research never repeats lost work.
  - **Linked Access Channel (`access_channel_id`):** One-click view of the institution's portal URL, support phone line, customer reference number, and credential-manager hint.
  - **Impact Tier (`impact_tier`):** `BLOCKING_ANCHOR`, `MATERIAL_RECURRING`, or `MINOR_OPTIONAL`.

### 4.2 Access Channels, Business Metadata & Credential-Safe Hints (`entry.core`)
Because multi-month discovery requires logging back into portals and calling institutions over time—and because those same channels are reused after cutover for statements, renewals, and bank interest/fee disputes—all entity and channel metadata lives natively in **`entry.core`**:
- **Business & Counterparty Identifiers (`parties` & `party_roles`):** Store canonical entity details (`legal_name`, `trading_name`, `display_name`, `tax_identifier_type` / `tax_identifier_value` such as `ABN` and `secondary_reg_value` such as `ACN`, `country_code`, `registered_address`, `contact_email`, `primary_phone`, and composable roles `LENDER`, `SUPPLIER`, `CUSTOMER`, `LESSOR`, `INSURER`, `TAX_AUTHORITY`).
- **Portal, Phone & Account Access Pointers (`party_access_channels`):** Record:
  - `channel_label` & `channel_type` (`WEB_PORTAL`, `PHONE_SUPPORT`, `EMAIL_DESK`, `MOBILE_APP`, `POSTAL`),
  - `portal_url`, `phone_number`, `support_hours_note`, and `account_or_ref_number` (Customer ID, policy #, loan ref, BPAY CRN),
  - `login_identifier_hint` (e.g., *"Client ID 884120 or primary email"*), `mfa_method_hint` (e.g., *"Authenticator app on primary phone"*), and `retrieval_notes` (navigation path inside the portal),
  - **Credential-Safe Vault Pointer (`vault_provider`, `vault_item_hint`):** References the item name/path inside an external password manager (`1PASSWORD`, `APPLE_PASSWORDS`, `BITWARDEN`, `PHYSICAL_SAFE`).
  - **Strict Security Invariant:** `entry.core` **never** stores raw passwords, PINs, or 2FA cryptographic seeds (`PLAINTEXT_CREDENTIALS_PROHIBITED` validation error if secret fields are submitted).

### 4.3 Evidence Storage Locations & Provenance (`entry.core.evidence_documents`)
- Every bill, statement, contract, settlement notice, or receipt captured during or after discovery records **where it is stored**:
  - `storage_backend`: `LOCAL_VAULT`, `S3_OBJECT`, `CLOUD_DRIVE`, `SHAREPOINT`, `EMAIL_ARCHIVE`, `PHYSICAL_FOLDER`, or `EXTERNAL_PORTAL`.
  - `storage_location`: Exact S3 URI, local path, cloud folder path, or physical filing cabinet/folder label (e.g., `"Home Office Filing Cabinet -> Drawer 2 -> Blue Property Folder"`).
  - `is_digitized_copy` & `sha256_hex`: Allows users to log a physical or external document location immediately (`is_digitized_copy = FALSE`) during discovery, then attach the scanned PDF (`is_digitized_copy = TRUE` + `sha256_hex`) later without losing links.

### 4.4 Frequency Normalization & Sinking-Fund Engine
- Accepts obligations in their natural real-world cadence: **Daily** (e.g., `$107/day` mortgage payment, `$15/workday` commute snack), **Weekly**, **Fortnightly**, **Monthly**, **Quarterly** (council rates, water, electricity, BAS), and **Annual** (rego, CTP, comprehensive insurance, prime/software renewals).
- Normalizes every obligation across **Daily / Weekly / Fortnightly / Monthly / Annual** equivalents (using exact integer cents) so users can compare total commitments directly against net household or business income.
- Automatically generates **Sinking-Fund Reserve Schedules** (1/12th monthly or 1/26th fortnightly set-asides) for quarterly and annual obligations so lump-sum bills do not distort operating cash flow.

### 4.5 Live Shadow Observation & Pattern Detector
- Ingests bank, credit card, and POS/merchant CSV/OFX statements during `CALIBRATING`.
- Clusters recurring merchants, detects interval regularity, and surfaces **"Did We Catch This?"** reconciliation cards whenever repeat spend or direct debits appear without a matching discovery item.
- Separates **Committed Fixed Costs** from **Variable / Habit & Consumable Spend** so users can distinguish structural living/operating costs from discretionary or operational leaks.

---

## 5. Dual-Profile Discovery Packs (`PERSONAL` vs. `BUSINESS`)

| Discovery Dimension | `PERSONAL` Lens (**Life & Household Mapper**) | `BUSINESS` Lens (**Business Readiness & Financial Discovery**) |
| :--- | :--- | :--- |
| **1. Anchors & Structure** | Bank/offset accounts, credit cards, home loan/mortgage, novated car leases, household members, lender/insurer portals, phone numbers & filing locations | Business bank/merchant accounts, overdrafts/loans, commercial leases, ABN/ACN/GST/BAS & payroll/super setup, supplier/bank contact channels & vault hints |
| **2. Guided Research Prompts** | • Housing: Mortgage cadence, council rates, strata levies, home & contents insurance, property purchase settlement statement<br>• Utilities & Comms: Electricity, gas, water, NBN, family mobile plans<br>• Vehicles & Commute: Novated pre/post-tax splits, fuel, rego/CTP, e-tags, train/Opal fares<br>• Household & Life: Groceries, pantry/IT consumables, kids' school/uni expenses, streaming/app subscriptions, health & life cover | • Premises & Overheads: Rent/outgoings, power/water/internet, public liability & business insurance<br>• Compliance & Tax: Last 4 BAS lodgements, PAYG withholding, super clearing, industry/council permits<br>• Operations & Supplies: Core suppliers, packaging/consumables (bags, toner, chemicals), POS/merchant fees, SaaS tools<br>• Assets & Fleet: Equipment register, vehicle finance, warranties |
| **3. Specialized Untangling Tools** | • **Habit & Friction Insights:** Flags high-frequency micro-spend (e.g., drive-home snack stops) and models savings reallocation without harsh lockouts<br>• **Household Tagging:** Optional tagging by person or vehicle without adding accounting jargon | • **Personal vs. Business Tagger:** One-click separation of mixed owner drawings/personal card spend before posting<br>• **Unpaid AP / AR Catch-Up:** Captures open supplier bills (`Entry.Payables`) and unpaid customer invoices (`Entry.Receivables`) for day-one aging<br>• **Accountant Handover Pack:** Exports verified balances, `PROVISIONAL` estimates, evidence locations, and unresolved research items for bookkeeper/tax-agent sign-off |

---

## 6. Starter Cutover, `entry.core` Continuity & Post-Cutover Refinement Workflow

### 6.1 Atomic Starter Cutover (`READY_FOR_CUTOVER` → `LIVE`)
When the user confirms **Start Bookkeeping Now**:
1. **Opening Ledger Balances (`Entry.Books`):** Posts balanced opening asset, liability, and equity/net-worth entries on the chosen cutover date (`baseline_date`), tagging any provisional figures with `PROVISIONAL_BASELINE` metadata and linking `cutover_journal_id` back to `entry.core.baseline_items`.
2. **Continuity & Promotion in `entry.core`:** Transitions `books.onboarding_state` to `'LIVE'` while keeping all canonical `parties` (`ABN`/`ACN`, roles), `party_access_channels` (portal URLs, phone numbers, account references, credential-manager hints), and `evidence_documents` (`storage_backend` & `storage_location`) active across all subledgers for ongoing daily use.
3. **Subledger Seeding:**
   - **`Entry.Treasury`:** Activates bank accounts, offset balances, and cash-flow forecast calendars.
   - **`Entry.Lease` & `Entry.Loan`:** Activates amortization schedules, purpose-lot baselines (`loan_purpose_lots`), novated packaging pools, and compliance/renewal ticklers.
   - **`Entry.Payables` & `Entry.Receivables`:** Seeds recurring bill/subscription calendars (personal) or open AP/AR aging items (business).
   - **`Entry.Assets`:** Seeds property, vehicles, and equipment at verified historical cost or conservative baseline valuation (`ESTIMATED`), recording mid-life prior accumulated depreciation where applicable.
   - **`Entry.Stock`:** Seeds initial pantry/household or shop consumable items with low-stock and expiry thresholds.
   - **`Entry.Budget`:** Creates initial category budgets and sinking-fund targets derived from observed averages.
4. **Audit Trail & Governance:** Records the cutover event in `entry.core.audit_log_entries` (`action_type = 'CUTOVER_PROMOTE'`) with `X-Request-Id`, `Idempotency-Key`, actor attribution (`OWNER` or `SOLE_TRADER` `self_attested = TRUE` / `MULTI_USER_SOD` approval), and a snapshot of the readiness scorecard.

### 6.2 Post-Cutover Refinement Queue
Launching `LIVE` does not discard unfinished research:
- All remaining `ESTIMATED` or `NEEDS_RESEARCH` rows in `entry.core.baseline_items` appear in a persistent **Baseline Refinement** drawer inside `Entry.Books` / `Entry.Treasury`, preserving their `last_checked_at` timestamps, `next_followup_at` reminders, `where_to_get_hint` notes, `party_access_channels`, `baseline_research_logs` history, and `storage_location` pointers across multi-month follow-ups.
- When a user later confirms an estimated loan balance, receives an overdue quarterly bill, or locates a historical statement:
  - **Evidence & Channel Link:** Attaches the document (`POST /api/v1/core/evidence`) and logs the verification step (`POST /api/v1/core/baseline-items/{id}/research-logs` with `outcome_status = 'VERIFIED'`).
  - **Schedule / Budget Updates:** Updates future recurring schedules and sinking-fund targets cleanly.
  - **Opening Balance True-Ups:** Posts a linked, dated **Opening Balance Adjustment** entry in `Entry.Books` (never silently mutating posted history), sets `confidence_status = 'VERIFIED'`, records `resolved_at`, and clears the `PROVISIONAL_BASELINE` badge.

---

## 7. Phased Implementation Plan

1. **Phase 1 — Discovery State Machine, `entry.core` Provenance & Questionnaire Engine:** Wire `books.onboarding_state` (`DISCOVERY`, `CALIBRATING`, `READY_FOR_CUTOVER`, `LIVE`), profile-driven JSON question packs (`personal_au_household_v1`, `business_au_small_enterprise_v1`), `baseline_items` + `baseline_research_logs` retrieval provenance, `party_access_channels` (enforcing zero plaintext credentials), and `evidence_documents` storage-location pointers.
2. **Phase 2 — Statement Ingestion & Pattern Detector:** Build staging CSV/OFX import, merchant/cadence clustering, `"Did We Catch This?"` cards, and the `BUSINESS` personal-vs.-business spend separator.
3. **Phase 3 — Sufficiency Evaluator, Starter Cutover Commit & `entry.core` Continuity:** Implement the 4-pillar readiness scorecard, `"Start Now With Known Gaps"` override, atomic cutover into `Entry.Books` + subledgers while preserving `entry.core` access channels and storage locations for `LIVE` operations, and the **Post-Cutover Refinement Queue**.
4. **Phase 4 — Verification & End-to-End Tests:** Add automated tests covering multi-month calibration, research log persistence across sessions, plaintext credential rejection (`422`), digital and physical storage pointers, sufficiency gating (blocking vs. ready states), provisional cutover entries, and post-cutover linked true-up adjustments across both `PERSONAL` and `BUSINESS` books.