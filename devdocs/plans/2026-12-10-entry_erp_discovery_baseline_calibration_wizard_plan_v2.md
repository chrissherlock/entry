# Entry.ERP Discovery & Baseline Calibration Wizard Plan (V2.1)

<!-- lifecycle-metadata -->
> **Status:** `Implemented`
> **Owner:** entry.core
> **Updated:** 2026-12-14
> **Roadmap Stage:** Wave 1 / Layer 1 (Baseline Calibration — Implemented in `src/models/core/onboarding.js` & `/api/v1/core/onboarding/*`)
> **Linked Issues:** #69

**Scope & Purpose:** This specification defines the shared, dual-profile **Discovery & Baseline Calibration Wizard** for **Entry.ERP**, supporting both PERSONAL (**Life & Household Mapper**) and BUSINESS (**Business Readiness & Financial Discovery**) book profiles on top of **Entry.Books** as the single financial source of truth. It introduces an explicit **Sufficiency & Readiness Gate**, **Starter Cutover**, and **Post-Cutover Refinement Queue** so users neither start with blind opening guesses nor stall in endless pre-launch research.
-----
## 1. Core Problem & Design Philosophy
Most households and small businesses do not begin bookkeeping with pristine opening balances, complete supplier/bill lists, or organized asset registers. Traditional ERP setups fail in two opposite ways:
1.  **Premature Cutover:** Forcing users to guess opening balances on day one, polluting the double-entry ledger with inaccurate numbers.
2.  **Endless Perfectionism:** Leaving onboarding open-ended so users keep hunting for minor receipts or annual notices and never start recording real transactions.
**Solution:** Treat onboarding as a **stateful, pausable 30–90 day Discovery & Observation phase** governed by an objective **Sufficiency & Readiness Gate**. Once core balances, primary cash flows, and essential recurring obligations meet the starter threshold, the system commits a clean **Starter Opening Baseline** into Entry.Books and carries any remaining unverified items forward into a **Post-Cutover Refinement Queue**.
-----
## 2. Lifecycle State Machine
Books enter in DISCOVERY mode by default (while allowing experienced users with clean opening trial balances to skip straight to LIVE):
``` Unset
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
|  |  |
| :- | :- |
| **State** | **Behavior & Allowed Operations** |
| **DISCOVERY** | Guided questionnaire, research checklist, account/loan/lease discovery, and initial statement/CSV imports in staging. |
| **CALIBRATING** | Active observation window (default 60 days / 2 billing months) where recurring merchants, cadences, habits, and consumables are detected and refined without ledger lock friction. |
| **READY\_FOR\_CUTOVER** | Sufficiency criteria met (or explicitly overridden with known gaps flagged); user reviews proposed opening balances, sinking funds, and starter budgets. |
| **LIVE** | Opening balances committed to Entry.Books and subledgers (Entry.Treasury, Entry.Payables, Entry.Receivables, Entry.Stock, Entry.Assets, Entry.Lease); unresolved items move to the **Post-Cutover Refinement Queue**. |

-----
## 3. Sufficiency & Readiness Gate ("Enough to Start")
To prevent open-ended stalling while protecting ledger integrity, the wizard continuously evaluates a **Readiness & Sufficiency Score** across four mandatory pillars and surfaces a transparent status banner (*Keep Observing*, *Research Required*, or *Ready for Starter Cutover*):
### 3.1 Readiness Pillars & Thresholds
|  |  |  |
| :- | :- | :- |
| **Pillar** | **What Is Checked** | **Minimum Threshold for Starter Cutover** |
| **1. Core Cash & Liability Anchors** | Primary bank/offset accounts, credit cards, mortgages/loans, and active leases | **100% of active primary accounts** have a verified or explicitly flagged PROVISIONAL opening balance and cutover date. |
| **2. Primary Income & Committed Outgoings** | Pay cycles, salary packaging/novated splits, housing/premises rent or mortgage, core utilities, and statutory obligations | **$\ge$ 85% of major recurring obligations** captured (with quarterly/annual bills assigned a cadence and sinking-fund rule). |
| **3. Observation Coverage** | Imported statement/transaction history across the observation window | **At least 1 full pay/billing cycle** observed (recommended **60 days** for mixed weekly/monthly household or shop rhythms), with uncategorized transactions below **10%**. |
| **4. Business-Specific Catch-Up (BUSINESS only)** | Mixed personal/owner drawings separated; known unpaid supplier bills (AP) and customer invoices (AR) logged | **0 untagged owner-drawing suspects** in staging; initial AP/AR open balances recorded or explicitly confirmed $0. |

### 3.2 Three Clear System Recommendations
1.  **KEEP\_OBSERVING:** Observation window is still early (e.g., $<$ 1 full pay cycle) or variable spend (groceries, commute habits, shop consumables) has too few data points to form reliable averages.
2.  **RESEARCH\_REQUIRED:** One or more high-impact anchors (such as a mortgage/loan balance, novated packaging statement, BAS/GST status, or commercial lease schedule) are still marked NEEDS\_RESEARCH. The wizard highlights the exact blocking items and where to find them.
3.  **READY\_FOR\_CUTOVER:** Core thresholds are satisfied. The user can commit **Starter Opening Balances** immediately—or continue observing if they want higher precision on seasonal bills.
### 3.3 "Start Now With Known Gaps" Override
  - Users who have satisfied **Pillar 1 (Core Cash & Liability Anchors)** can invoke **"Start Bookkeeping Now"** even if minor bills, subscriptions, or secondary asset valuations remain ESTIMATED or NEEDS\_RESEARCH.
  - Any non-blocking gaps are tagged PROVISIONAL\_BASELINE and placed automatically into the **Post-Cutover Refinement Queue**.
-----
## 4. Shared Discovery Engine Capabilities
### 4.1 Pausable Task-Based Questionnaire ("Research & Come Back")
Every discovery prompt supports three states so users never feel forced to invent numbers:
  - **VERIFIED:** Amount, frequency/cadence, next due date, and funding account confirmed against a source document.
  - **ESTIMATED:** Working placeholder logged so cash-flow forecasts remain realistic, visually badged ESTIMATED until confirmed.
  - **NEEDS\_RESEARCH:** Generates a structured **Research To-Do Card** containing:
      - **Where to Look Hint** (e.g., *"Search email for 'Rate Notice' or 'Tax Invoice'"*, *"Export last 12 months CSV from bank portal"*, *"Check employer salary packaging statement"*).
      - **Impact Tier** (BLOCKING\_ANCHOR, MATERIAL\_RECURRING, or MINOR\_OPTIONAL).
### 4.2 Frequency Normalization & Sinking-Fund Engine
  - Accepts obligations in their natural real-world cadence: **Daily** (e.g., $107/day mortgage payment, $15/workday commute snack), **Weekly**, **Fortnightly**, **Monthly**, **Quarterly** (council rates, water, electricity, BAS), and **Annual** (rego, CTP, comprehensive insurance, prime/software renewals).
  - Normalizes every obligation across **Daily / Weekly / Fortnightly / Monthly / Annual** equivalents so users can compare total commitments directly against net household or business income.
  - Automatically generates **Sinking-Fund Reserve Schedules** (1/12th monthly or 1/26th fortnightly set-asides) for quarterly and annual obligations so lump-sum bills do not distort operating cash flow.
### 4.3 Live Shadow Observation & Pattern Detector
  - Ingests bank, credit card, and POS/merchant CSV/OFX statements during CALIBRATING.
  - Clusters recurring merchants, detects interval regularity, and surfaces **"Did We Catch This?"** reconciliation cards whenever repeat spend or direct debits appear without a matching discovery item.
  - Separates **Committed Fixed Costs** from **Variable / Habit & Consumable Spend** so users can distinguish structural living/operating costs from discretionary or operational leaks.
-----
## 5. Dual-Profile Discovery Packs (PERSONAL vs. BUSINESS)
|  |  |  |
| :- | :- | :- |
| **Discovery Dimension** | **PERSONAL Lens (Life & Household Mapper)** | **BUSINESS Lens (Business Readiness & Financial Discovery)** |
| **1. Anchors & Structure** | Bank/offset accounts, credit cards, home loan/mortgage, novated car leases, household members | Business bank/merchant accounts, overdrafts/loans, commercial leases, ABN/GST/BAS & payroll/super setup |
| **2. Guided Research Prompts** | • Housing: Mortgage cadence, council rates, strata levies, home & contents insurance • Utilities & Comms: Electricity, gas, water, NBN, family mobile plans • Vehicles & Commute: Novated pre/post-tax splits, fuel, rego/CTP, e-tags, train/Opal fares • Household & Life: Groceries, pantry/IT consumables, kids' school/uni expenses, streaming/app subscriptions, health & life cover | • Premises & Overheads: Rent/outgoings, power/water/internet, public liability & business insurance • Compliance & Tax: Last 4 BAS lodgements, PAYG withholding, super clearing, industry/council permits • Operations & Supplies: Core suppliers, packaging/consumables (bags, toner, chemicals), POS/merchant fees, SaaS tools • Assets & Fleet: Equipment register, vehicle finance, warranties |
| **3. Specialized Untangling Tools** | • **Habit & Friction Insights:** Flags high-frequency micro-spend (e.g., drive-home snack stops) and models savings reallocation without harsh lockouts • **Household Tagging:** Optional tagging by person or vehicle without adding accounting jargon | • **Personal vs. Business Tagger:** One-click separation of mixed owner drawings/personal card spend before posting • **Unpaid AP / AR Catch-Up:** Captures open supplier bills (Entry.Payables) and unpaid customer invoices (Entry.Receivables) for day-one aging • **Accountant Handover Pack:** Exports verified balances, PROVISIONAL estimates, and unresolved research items for bookkeeper/tax-agent sign-off |

-----
## 6. Starter Cutover & Post-Cutover Refinement Workflow
### 6.1 Atomic Starter Cutover (READY\_FOR\_CUTOVER → LIVE)
When the user confirms **Start Bookkeeping Now**:
1.  **Opening Ledger Balances (Entry.Books):** Posts balanced opening asset, liability, and equity/net-worth entries on the chosen cutover date, tagging any provisional figures with PROVISIONAL\_BASELINE metadata.
2.  **Subledger Seeding:**
      - **Entry.Treasury:** Activates bank accounts, offset balances, and cash-flow forecast calendars.
      - **Entry.Lease & Entry.Loan:** Activates amortization schedules, novated packaging pools, and compliance/renewal ticklers.
      - **Entry.Payables & Entry.Receivables:** Seeds recurring bill/subscription calendars (personal) or open AP/AR aging items (business).
      - **Entry.Stock:** Seeds initial pantry/household or shop consumable items with low-stock and expiry thresholds.
      - **Entry.Budget:** Creates initial category budgets and sinking-fund targets derived from observed averages.
3.  **Audit Trail & Governance:** Records cutover event with X-Request-Id, Idempotency-Key, actor attribution (BOOK\_OWNER or SOLE\_TRADER self-attestation / multi-user approval), and a snapshot of the readiness scorecard.
      - Confirm 100% Offset Mechanics: Make sure the account you consolidate into is a true 100% offset account on the loan facility (and if you have split fixed/variable loans, verify which loan is actually being offset).
### 6.2 Post-Cutover Refinement Queue
Launching LIVE does not discard unfinished research:
  - All remaining ESTIMATED or NEEDS\_RESEARCH items appear in a persistent **Baseline Refinement** drawer inside Entry.Books / Entry.Treasury.
  - When a user later confirms an estimated loan balance, receives an overdue quarterly bill, or discovers an annual subscription:
      - **Schedule / Budget Updates:** Updates future recurring schedules and sinking-fund targets cleanly.
      - **Opening Balance True-Ups:** Posts a linked, dated **Opening Balance Adjustment** entry (never silently mutating posted history) and clears the PROVISIONAL\_BASELINE badge.
-----
## 7. Phased Implementation Plan
1.  **Phase 1 — Discovery State Machine & Questionnaire Engine:** Add onboarding\_state (DISCOVERY, CALIBRATING, READY\_FOR\_CUTOVER, LIVE), profile-driven JSON question packs (personal\_au\_household\_v1, business\_au\_small\_enterprise\_v1), and the VERIFIED / ESTIMATED / NEEDS\_RESEARCH task queue.
2.  **Phase 2 — Statement Ingestion & Pattern Detector:** Build staging CSV/OFX import, merchant/cadence clustering, "Did We Catch This?" cards, and the BUSINESS personal-vs.-business spend separator.
3.  **Phase 3 — Sufficiency Evaluator & Starter Cutover Commit:** Implement the 4-pillar readiness scorecard, "Start Now With Known Gaps" override, atomic cutover into Entry.Books + subledgers, and the **Post-Cutover Refinement Queue**.
4.  **Phase 4 — Verification & End-to-End Tests:** Add automated tests covering multi-month calibration, sufficiency gating (blocking vs. ready states), provisional cutover entries, and post-cutover linked true-up adjustments across both PERSONAL and BUSINESS books.