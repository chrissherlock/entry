# Accounting Basis & Financial Reporting — Conformance Summary (`#14`)

| Metadata | Details |
| :--- | :--- |
| **Document Role** | Implementation/conformance summary; not the complete normative accounting or financial-reporting requirements specification |
| **Authority** | Normative requirements are defined by the applicable accounting standards and approved Entry domain specifications/ADRs. This document records a bounded summary of current claims and verification references. |
| **Status** | Conformance summary; current claims require revalidation against the cited source and test commit before reuse |

> **Important:** This document describes selected implemented capabilities and exclusions. It does not define the complete target accounting/reporting contract. Do not use its capability list or exclusions to narrow normative requirements. Keep implementation status here; put complete target requirements in the governing normative specifications.

## 1. Accounting Scope & Qualified Claims

Entry implements **double-entry bookkeeping** supporting **accrual** (default) and **cash** accounting methods for **single-entity small-to-medium businesses, sole traders, and personal finance ledgers**.

### Verified & Supported Capabilities
- **Fundamental Accounting Equation:** Every posted journal entry satisfies $\sum \text{Debits} = \sum \text{Credits}$ in integer cents.
- **Core Financial Statements (`src/models/finance/reports.js`):**
  1. **As-Of Trial Balance (`getTrialBalance`):** Debits equal Credits at any historical cutoff date.
  2. **Income Statement / Profit & Loss (`getIncomeStatement`):** Period-bounded revenue minus expenses (`netIncomeCents`).
  3. **Classified Balance Sheet (`getBalanceSheet`):** Point-in-time `Assets = Liabilities + Equity` (including current-period unclosed net income), respecting contra-account normal balances.
  4. **Statement of Changes in Equity (`getEquityStatement`):** Reconciles Beginning Equity + Net Income ± Capital/Drawing movements = Ending Equity.
  5. **Indirect Cash Flow Statement (`getCashFlowStatement`):** Reconciles Net Income + non-cash adjustments + working-capital changes + investing/financing flows = Ending Cash.
- **Period Controls & Immutability:** Locked periods block backdated mutations (`423 Locked`), corrections require explicit reversing entries (`voidJournalEntry`), and Year-End Close rolls net income/loss into Retained Earnings (`3200`) while locking the closed fiscal year.

### Explicit Exclusions / Non-Claims
Entry does **not** claim full statutory compliance with all disclosure rules of US GAAP (ASC), IFRS, or AASB. For the authoritative standard-by-standard compliance baseline, live defects, and remediation issue ownership, see the [IFRS & AASB Conformance Specification](ifrs-and-aasb-conformance.md). Specifically out of scope today:
- Multi-entity intercompany eliminations and consolidated group statements (planned Phase 5; see [ADR-0002](../adr/0002-accounting-entity-and-ledger-boundaries.md)).
- Complex statutory note disclosures (e.g., full IFRS 16 / AASB 16 lessor, sale-and-leaseback, and asset-class disclosures beyond core commercial/novated lessee schedules; deferred tax asset/liability provisioning under IAS 12 / ASC 740; AASB 1060 Tier 2 Simplified Disclosures; AASB 1054 Australian Additional Disclosures; stock-based compensation; earnings per share).
- Automated statutory filing submission to regulators.

---

## 2. Traceable Reporting Test Matrix

| ID | Statement / Workflow | Invariant Verified | Automated Test |
|---|---|---|---|
| `RPT-01` | Opening Balances | Assets = Opening Balance Equity (`3900`), zero float drift | `test/gaap-reporting-spec.test.js` |
| `RPT-02` | Income Statement | Revenue − Refunds − Operating & Accrued Expenses = exact Net Income | `test/gaap-reporting-spec.test.js` |
| `RPT-03` | Balance Sheet | `Assets === Liabilities + Equity` (`isBalanced === true`) including unclosed Net Income | `test/gaap-reporting-spec.test.js` |
| `RPT-04` | Equity Statement | `Beginning Equity + Net Income === Ending Equity` | `test/gaap-reporting-spec.test.js` |
| `RPT-05` | Reversals & Period Boundaries | Voided entry reverses cleanly; prior-period transactions excluded from current P&L | `test/gaap-reporting-spec.test.js` |
| `RPT-06` | Year-End Close | Rolls Net Income into Retained Earnings (`3200`), locks closed FY, preserves Balance Sheet equality | `test/gaap-reporting-spec.test.js` |
| `RPT-07` | Indirect Cash Flow | Reconciles Net Income + working capital to ending cash balance | `test/ledger.test.js` (Phase 2 suite) |
