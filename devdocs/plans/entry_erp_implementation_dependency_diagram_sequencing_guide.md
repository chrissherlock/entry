# Entry.ERP — Implementation Dependency Diagram & Sequencing Guide

<!-- lifecycle-metadata -->
> **Status:** `Approved`
> **Owner:** entry.erp
> **Updated:** 2026-12-14
> **Roadmap Stage:** Companion to Authoritative Master ERP Roadmap
> **Linked Issues:** #69

> **Source Reviewed:** `combined-plans.md` — explicitly mapping all **13 plan files** (`[1/13]` through `[13/13]`) into an implementation dependency graph and priority order.

## 1. Source Plan Index (`combined-plans.md`)

| # | Source Plan File in `combined-plans.md` | Primary Domain / Focus |
| :- | :--- | :--- |
| `[1/13]` | `2026-12-08-entry_books_gap_analysis_priority_roadmap.md` | `Entry.Books` gap analysis, `PERIOD_LOCKED` & DLQ recovery, cash-basis GST & BAS snapshots, bank categorization rules, audit hash-chaining, and multi-entity/FX deferrals |
| `[2/13]` | `2026-12-09-entry_lease_unified_module_implementation_plan.md` | Unified `entry.lease` plan (merging `erp.leasing` + `Entry.Lease` / novated leases, AASB 16 & ASC 842, RBAC/SoD & `SOLE_TRADER` self-attestation, linked reversals, and phases) |
| `[3/13]` | `2026-12-09-manual_update_plan_introduction_to_leasing.md` | User Manual update plan: *Introduction to Leasing* (commercial vs. Australian novated leases, FBT/ECM, EV rules, and `Entry.Books` control accounts) |
| `[4/13]` | `2026-12-09-novated_lease_ui_mid_term_onboarding_plan.md` | Novated lease UI & mid-term onboarding plan (linked Ex-GST/Inc-GST residual, ATO minimum residual estimator, separate payout quote, and `1260`/`1310` opening balances) |
| `[5/13]` | `2026-12-10-consumables_and_supplies_implementation_plan.md` | `Entry.Stock` consumables & supplies plan (pack-to-unit math, low-stock & expiry alerts for `BUSINESS` & `PERSONAL`, and stock outbox events) |
| `[6/13]` | `2026-12-10-dual_ui_business_and_personal_erp_plan.md` | Dual-UI architecture plan (`book_profile`: `BUSINESS` vs. `PERSONAL`, `show_accounting_details` escape hatch, terminology map, and Catalog Admin adaptation) |
| `[7/13]` | `2026-12-10-entry_erp_discovery_baseline_calibration_wizard_plan_v2.md` | Discovery & Baseline Calibration Wizard V2 (`DISCOVERY` -> `CALIBRATING` -> `READY_FOR_CUTOVER` -> `LIVE`, `VERIFIED`/`ESTIMATED`/`NEEDS_RESEARCH`, and Post-Cutover Refinement Queue) |
| `[8/13]` | `2026-12-10-entry_erp_horizontal_module_expansion_plan.md` | Horizontal module expansion plan v1 (`Entry.Assets`, `Entry.Payables`, `Entry.Receivables`, `Entry.Cash`, `Entry.Budget`, `Entry.Tax`, `Entry.Procure`, `Entry.Sales`, `Entry.Catalog`/`Entry.Directory`, `Entry.Projects`, `Entry.People`, `Entry.Vault`, `Entry.Insights`) |
| `[9/13]` | `2026-12-10-entry_erp_horizontal_module_expansion_plan_v2.md` | Horizontal module expansion plan v2 (refined module matrix with `Entry.Treasury`, `Entry.Catalog & Entry.CRM`, `Entry.Docs`, `Entry.Insights & Entry.Automate`, and `STANDARD` / `ACCOUNTANT` lens) |
| `[10/13]` | `2026-12-10-entry_erp_unified_roadmap.md` | Master unified roadmap (14-module directory, cross-module integration matrix, Waves 1–5, and 4 mandatory quality gates) |
| `[11/13]` | `2026-12-10-entry_loan_unified_implementation_architecture_plan.md` | Unified `entry.loan` plan (integer-cent/micro-cent amortization, 100% offset links, bank interest statement audits, covenants/collateral/workouts, and Avalanche/Snowball payoff) |
| `[12/13]` | `2026-12-10-entry_payables_module_specification.md` | `entry.payables` module specification (supplier master, PO/receipt/2-3-4-way matching & ERS, duplicate/copy/statement/short-pay controls, payment batches, and escheatment) |
| `[13/13]` | `2026-12-10-treasury_unified_implementation_architecture_plan.md` | Unified `entry.treasury` plan (CSV/OFX/MT940/`camt.053`, `ledger`/`cleared`/`float` value-dated balances, bank rec, Receipts & Payments + Sources & Uses forecasts, pools/netting, and sinking funds) |

## 2. Dependency Diagram (Referenced by Plan ID & Filename)

```mermaid
flowchart TB
    subgraph P0["Priority 0: Ledger & Outbox Hardening"]
        P1_PLAN["[1/13] 2026-12-08-entry_books_gap_analysis_priority_roadmap.md<br/>(PERIOD_LOCKED code, DLQ recovery, verified journalEntryId)"]
        P10_PLAN["[10/13] 2026-12-10-entry_erp_unified_roadmap.md<br/>(Wave 1 spine, outbox idempotency & control-account rules)"]
    end

    subgraph P1["Priority 1: Dual-Profile Shell & Calibration Wizard"]
        P6_PLAN["[6/13] 2026-12-10-dual_ui_business_and_personal_erp_plan.md<br/>(BUSINESS vs. PERSONAL shell, show_accounting_details, Catalog Admin)"]
        P7_PLAN["[7/13] 2026-12-10-entry_erp_discovery_baseline_calibration_wizard_plan_v2.md<br/>(Sufficiency gate, VERIFIED/ESTIMATED/NEEDS_RESEARCH, cutover & refinement queue)"]
    end

    subgraph P2["Priority 2: Core Capital, Cash & Debt Subledgers"]
        P2_PLAN["[2/13] 2026-12-09-entry_lease_unified_module_implementation_plan.md<br/>(Merge erp.leasing + Entry.Lease, AASB 16/ASC 842, SoD/Sole-Trader, reversals)"]
        P4_PLAN["[4/13] 2026-12-09-novated_lease_ui_mid_term_onboarding_plan.md<br/>(Linked Ex/Inc-GST residual, ATO estimator, payout quote, 1260/1310 opening bal)"]
        P3_PLAN["[3/13] 2026-12-09-manual_update_plan_introduction_to_leasing.md<br/>(User Manual: Introduction to Leasing & Novated/FBT/ECM guide)"]
        P13_PLAN["[13/13] 2026-12-10-treasury_unified_implementation_architecture_plan.md<br/>(Bank feeds, value-dated cleared/float balances, rec, cash forecasts, sinking funds)"]
        P11_PLAN["[11/13] 2026-12-10-entry_loan_unified_implementation_architecture_plan.md<br/>(Amortization, 100% offset links, bank interest statement audit, covenants/payoff)"]
    end

    subgraph P3["Priority 3: Payables, Consumables & Tax/Cash Ergonomics"]
        P12_PLAN["[12/13] 2026-12-10-entry_payables_module_specification.md<br/>(Supplier master, 2/3/4-way & ERS matching, duplicate checks, payment batches)"]
        P5_PLAN["[5/13] 2026-12-10-consumables_and_supplies_implementation_plan.md<br/>(Entry.Stock consumables, pack-to-unit math, low-stock & expiry alerts)"]
    end

    subgraph P4["Priority 4: Secondary Horizontal Modules & Audit Polish"]
        P8_PLAN["[8/13] 2026-12-10-entry_erp_horizontal_module_expansion_plan.md<br/>(Initial horizontal module breakdown: Assets, AR, Budget, Tax, Procure, Sales, etc.)"]
        P9_PLAN["[9/13] 2026-12-10-entry_erp_horizontal_module_expansion_plan_v2.md<br/>(Refined horizontal matrix: Entry.Treasury, Entry.Catalog/CRM, Entry.Docs, Entry.Insights)"]
    end

    P1_PLAN --> P6_PLAN
    P10_PLAN --> P6_PLAN
    P6_PLAN --> P7_PLAN

    P7_PLAN --> P2_PLAN
    P7_PLAN --> P13_PLAN
    P7_PLAN --> P11_PLAN

    P2_PLAN --> P4_PLAN
    P4_PLAN --> P3_PLAN
    P13_PLAN -->|"Daily EOD cleared offset & interest debits"| P11_PLAN
    P11_PLAN & P2_PLAN -->|"Scheduled repayments & credit headroom"| P13_PLAN

    P13_PLAN -->|"Payment batch execution & rec"| P12_PLAN
    P12_PLAN -->|"Approved payment batches & 3-way match"| P13_PLAN
    P6_PLAN & P12_PLAN --> P5_PLAN
    P1_PLAN -->|"Cash-basis GST, BAS snapshots & bank rules"| P12_PLAN

    P10_PLAN & P12_PLAN & P13_PLAN & P5_PLAN --> P8_PLAN
    P8_PLAN --> P9_PLAN
    P1_PLAN -->|"Audit hash-chaining, retire stubs; defer multi-entity & FX Phase 2"| P9_PLAN
```

### Plain-Text / ASCII Fallback (For Viewers Without Mermaid Support)

```text
PRIORITY 0: Ledger & Outbox Hardening
  [1/13] 2026-12-08-entry_books_gap_analysis_priority_roadmap.md  (PERIOD_LOCKED, DLQ, ack check)
  [10/13] 2026-12-10-entry_erp_unified_roadmap.md               (Wave 1 spine & control accounts)
     │
     ▼
PRIORITY 1: Dual-Profile Shell & Calibration Wizard
  [6/13] 2026-12-10-dual_ui_business_and_personal_erp_plan.md   (BUSINESS/PERSONAL & Catalog Admin)
     │
     ▼
  [7/13] 2026-12-10-entry_erp_discovery_baseline_calibration_wizard_plan_v2.md (Sufficiency & cutover)
     │
     ├──▶ [2/13] 2026-12-09-entry_lease_unified_module_implementation_plan.md
     │         └──▶ [4/13] 2026-12-09-novated_lease_ui_mid_term_onboarding_plan.md
     │                   └──▶ [3/13] 2026-12-09-manual_update_plan_introduction_to_leasing.md
     │
     ├──▶ [13/13] 2026-12-10-treasury_unified_implementation_architecture_plan.md
     │         └──<══(Offset & Interest Audit Feeds)══>── [11/13] 2026-12-10-entry_loan_unified_implementation_architecture_plan.md
     │
     ▼
PRIORITY 3: Payables, Consumables & Tax/Cash Ergonomics
  [12/13] 2026-12-10-entry_payables_module_specification.md
  [5/13]  2026-12-10-consumables_and_supplies_implementation_plan.md
  (plus [1/13] cash-basis GST/BAS snapshots & bank categorization rules)
     │
     ▼
PRIORITY 4: Secondary Horizontal Modules & Audit Polish
  [8/13] 2026-12-10-entry_erp_horizontal_module_expansion_plan.md
     └──▶ [9/13] 2026-12-10-entry_erp_horizontal_module_expansion_plan_v2.md
            (Defer multi-entity consolidation & FX Phase 2 until needed)
```

## 3. Why Each Plan Sits Where It Does

* **`[1/13]` & `[10/13]` First:** Hardening `PERIOD_LOCKED`, DLQ recovery, and verified `journalEntryId` acknowledgments in `Entry.Books` makes every downstream subledger safe to sync.
* **`[6/13]` then `[7/13]` Second:** Establishing `book_profile` (`BUSINESS` / `PERSONAL`), `show_accounting_details`, and Catalog Admin dual handling first lets the Discovery Wizard calibrate the right anchors for the chosen profile without forcing premature opening-balance guesses.
* **`[2/13] -> [4/13] -> [3/13]`, `[13/13]`, and `[11/13]` Third:** Consolidating `Entry.Lease` (`[2/13]`), fixing novated onboarding & ATO residual estimation (`[4/13]`), updating the leasing manual (`[3/13]`), and standing up `Entry.Treasury` (`[13/13]`) + `Entry.Loan` (`[11/13]`) establishes cash, offset, and debt fundamentals before commercial bill/stock workflows.
* **`[12/13]` & `[5/13]` (plus `[1/13]` GST/BAS/bank-rules) Fourth:** Once cash and lease/loan foundations are in place, `Entry.Payables` (`[12/13]`), `Entry.Stock` consumables (`[5/13]`), and Australian cash-basis GST / BAS snapshots / bank categorization rules (`[1/13]`) can be built cleanly.
* **`[8/13] -> [9/13]` Fifth (with Deferrals):** Use `[8/13]` to inventory all horizontal modules and `[9/13]` as the refined target matrix (`Entry.Treasury`, `Entry.Catalog`/`Entry.CRM`, `Entry.Docs`, `Entry.Insights`, etc.), while deferring multi-entity consolidation and FX Phase 2 until actively needed.