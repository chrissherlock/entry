# Entry.ERP — Implementation Dependency Diagram & Sequencing Guide

> **Source Reviewed:** `combined-plans.md` (13 plan documents across `Entry.Books`, `Entry.Lease`, `Entry.Stock`, `Entry.Loan`, `Entry.Payables`, `Entry.Treasury`, Dual-UI `BUSINESS` vs. `PERSONAL`, Discovery & Baseline Calibration Wizard, Horizontal Module Expansion, and Unified Roadmap).

---

## 1. High-Level Dependency Architecture

```mermaid
flowchart TB
    subgraph P0["Priority 0 — Ledger Integrity & Reliability Hardening"]
        B1["Entry.Books: PERIOD_LOCKED Code & DLQ Recovery"]
        B2["Outbox Contract: Idempotency-Key + Verified journalEntryId"]
    end

    subgraph P1["Priority 1 — Dual-Profile Shell & Onboarding Spine"]
        DUAL["Dual-UI Shell: book_profile (BUSINESS | PERSONAL) & show_accounting_details"]
        DISC["Discovery & Baseline Calibration Wizard (DISCOVERY -> CALIBRATING -> READY -> LIVE)"]
    end

    subgraph P2["Priority 2 — Core Capital, Cash & Debt Subledgers"]
        LEAS["Entry.Lease (Unified Commercial + Novated + ATO Estimator + Mid-Term Opening)"]
        TREA["Entry.Treasury (Bank Accounts, Value-Dated Cleared/Float Balances, Rec, Cash Forecast)"]
        LOAN["Entry.Loan (Amortization, 100% Offset Links, Bank Interest Statement Audit)"]
    end

    subgraph P3["Priority 3 — Commercial Subledgers, Stock & Tax"]
        PAYB["Entry.Payables (Suppliers, PO/Receipt Match, Duplicates, Payment Batches)"]
        STCK["Entry.Stock (Resale + Consumables, Pack-to-Unit, Low-Stock & Expiry Alerts)"]
        TAX["Entry.Books Tax & BAS (Cash-Basis GST Tax-Point & Lodged BAS Snapshots)"]
        RECT["Entry.Books Ergonomics (Categorization Rules & Auto-Transfer Pairing)"]
    end

    subgraph P4["Priority 4 — Secondary Horizontal Expansion & Polish"]
        EXP["Horizontal Modules: Assets, Receivables, Budgets, Projects, Vault, Insights"]
        AUD["Audit Hash-Chaining, Auditor ZIP Pack & Legacy Stub Cleanup"]
    end

    B1 --> DUAL
    B2 --> DUAL
    DUAL --> DISC
    DISC --> LEAS
    DISC --> TREA
    DISC --> LOAN

    TREA -->|"Daily Cleared Offset & Interest Feeds"| LOAN
    LEAS -->|"Deed / Pool / Mid-Term Balances & Payroll/Tax Links"| TREA
    LOAN & LEAS -->|"Scheduled Outflows & Credit Headroom"| TREA

    TREA --> PAYB
    PAYB -->|"Approved Payment Batches"| TREA
    PAYB --> STCK
    DUAL --> STCK
    B1 --> TAX
    TREA --> RECT

    PAYB & TREA & STCK & TAX --> EXP
    B1 & B2 --> AUD
```

---

## 2. Critical Path & Sequencing Rules

1. **Ledger & Outbox Hardening First (`Entry.Books`):** No subledger can safely report "synced" or recover from rejected/period-locked postings until `PERIOD_LOCKED` error handling, DLQ recovery, and verified `journalEntryId` acknowledgments are solid.
2. **Dual-Profile Shell & Discovery Before Feature Sprawl:** Introducing `book_profile` (`BUSINESS` | `PERSONAL`), `show_accounting_details`, and the `DISCOVERY` $\rightarrow$ `CALIBRATING` $\rightarrow$ `READY_FOR_CUTOVER` $\rightarrow$ `LIVE` wizard early prevents building redundant UIs or forcing premature opening-balance guesses.
3. **Treasury, Loan & Lease Before Payables/Stock/Tax:**
   * `Entry.Treasury` provides value-dated `CLEARED` balances and bank feeds needed by `Entry.Loan` (100% offset & interest statement audits), `Entry.Lease` (novated packaging pools & reversals), and `Entry.Payables` (payment execution & bank reconciliation).
   * Consolidating `erp.leasing` and `Entry.Lease` first also fixes the placeholder rent button, `NOV-MIG-*` separation, and mid-term opening-balance gaps before adding secondary modules.
4. **Consumables & Tax Snapshots Alongside Payables:** `Entry.Stock` consumables (low-stock & expiry alerts for both `BUSINESS` and `PERSONAL`) and Australian cash-basis GST / lodged BAS snapshots pair naturally with `Entry.Payables` and `Entry.Books` operational ergonomics.
5. **Defer Secondary Horizontal Modules & Exotic FX:** Multi-entity consolidation, foreign-currency revaluation (FX Phase 2), and secondary horizontal modules (`Entry.Projects`, `Entry.Vault`, `Entry.Insights`, etc.) sit at the end of the critical path until core financial subledgers are stable.

---

## 3. Reconciliation Note on Source Plans

* **Package Key Naming:** Several earlier plans refer to `erp.leasing`, `Entry.Pay`, or `Entry.Stock`, while the unified roadmap and newer specs standardize on `entry.lease`, `entry.treasury`, `entry.loan`, and `entry.payables` alongside `erp.books` (`Entry.Books`). Standardize on the canonical module/package names during implementation and keep backward-compatible route/event aliases only during migration.
* **User Manual Placement:** Add the *Introduction to Leasing* guide right at the start of the unified `entry.lease` manual section and cross-link it from the `BUSINESS` and `PERSONAL` onboarding tutorials.