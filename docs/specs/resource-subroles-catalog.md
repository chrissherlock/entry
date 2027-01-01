# Entry ERP — Resource Subroles Catalogue Specification

> **Status:** Normative Reference (Implemented in v2 Roles & Permissions)  
> **Date:** 2027-01-01  
> **Canonical Source of Truth:** `src/models/auth/permission-graph.js` (`CAPABILITY_REGISTRY`, `ACTION_IMPLIES`, `getDirectPrerequisites`, `buildSodEdges`, `buildResourceSubroles`)  
> **Related Documents:** [Entry UX/UI Architecture & DAG-First Projection DSL Specification](entry-ux-dag-projection-dsl-spec.md) · [ADR-0033](../adr/0033-custom-role-dag-prerequisite-enforcement.md) · [Managing Roles and Permissions](../guides/managing-roles-and-permissions.md) · [Permission Graph & Capabilities Guide](../guides/permission-graph-and-capabilities.md)

---

## 1. Purpose & Architectural Model

Entry's Permission DAG defines **111 capabilities** across **13 modules** (12 ERP modules plus Settings/IAM) grouped into **35 resource rows**. Because every action obeys strict prerequisite edges (`lookup → read → create / edit / approve / release / void / manage`, plus explicit cross-resource `requires` edges), the vast majority of raw checkbox combinations are invalid.

Instead of asking administrators to compose roles from raw capability checkboxes, each **resource row** exposes its exact finite set of DAG-closed capability combinations as named **Resource Subroles**:

- **Zero invalid intra-resource states:** Selecting any subrole guarantees intra-resource DAG closure (e.g., `Chart of Accounts Administrator` always includes `lookup`, `read`, and `manage`).
- **Explicit intra-module cross-row prerequisites (ADR-0036):** When a subrole depends on another resource row within the **same module** (e.g., `Journal Preparer` requires `Account Lookup` + `Tax Code Lookup`; `Supplier Bill Preparer` requires `Supplier Lookup`), the UI visibly locks the subrole until those prerequisite subroles are selected and offers one-click prerequisite inclusion. Cross-module permission prerequisites are prohibited by [ADR-0036](../adr/0036-module-scoped-permission-isolation-and-inter-module-trust.md); cross-module reference dropdowns are served over inter-module trust.
- **Governance-mode-aware SoD filtering:** Subroles that combine conflicting duties within a resource (e.g., `Journal Self-Approver (SoD)`) are hidden by default for structured multi-user organisations (`DUAL_DUTY_MAKER_CHECKER`) and surfaced with an explicit residual-risk / SoD warning when enabled (or for `SINGLE_OWNER` / sole-operator organisations).
- **Deterministic compilation:** Every subrole compiles deterministically to a canonical capability list validated fail-closed on the server (`POST /api/v1/erp/roles`, `PATCH /api/v1/erp/roles/:id` per [ADR-0033](../adr/0033-custom-role-dag-prerequisite-enforcement.md)).

---

## 2. Summary Index

Across all **13 modules**, the **35 resource groups** yield **177 valid subroles** (**142 active subroles** + 35 `No Access` states): **114 SoD-clean** active subroles and **28 SoD-flagged** combined subroles.

| Module | Resource Group | Total Subroles | Active Subroles | SoD-Clean Active | SoD-Flagged |
|---|---|---:|---:|---:|---:|
| **Entry.Books** | Accounts | 4 | 3 | 3 | 0 |
| **Entry.Books** | Tax Codes | 2 | 1 | 1 | 0 |
| **Entry.Books** | Journals | 10 | 9 | 6 | 3 |
| **Entry.Books** | Accounting Periods | 2 | 1 | 1 | 0 |
| **Entry.Treasury** | Bank Accounts | 3 | 2 | 2 | 0 |
| **Entry.Treasury** | Bank Statements | 4 | 3 | 3 | 0 |
| **Entry.Treasury** | Bank Transfers | 6 | 5 | 4 | 1 |
| **Entry.Payables** | Suppliers | 4 | 3 | 3 | 0 |
| **Entry.Payables** | Supplier Bills | 8 | 7 | 5 | 2 |
| **Entry.Payables** | Payment Batches | 6 | 5 | 4 | 1 |
| **Entry.Payables** | Payables Outbox Events | 4 | 3 | 3 | 0 |
| **Entry.Receivables** | Customers | 4 | 3 | 3 | 0 |
| **Entry.Receivables** | Customer Invoices | 6 | 5 | 4 | 1 |
| **Entry.Receivables** | Credit Limits | 17 | 16 | 6 | 10 |
| **Entry.Receivables** | Customer Receipts | 4 | 3 | 3 | 0 |
| **Entry.Receivables** | Receivables Outbox Events | 4 | 3 | 3 | 0 |
| **Entry.Stock** | Inventory Items | 4 | 3 | 3 | 0 |
| **Entry.Stock** | Locations | 2 | 1 | 1 | 0 |
| **Entry.Stock** | Stock Movements | 10 | 9 | 6 | 3 |
| **Entry.Stock** | Stock Outbox Events | 4 | 3 | 3 | 0 |
| **Entry.Pay** | Employees | 4 | 3 | 3 | 0 |
| **Entry.Pay** | Pay Runs | 6 | 5 | 4 | 1 |
| **Entry.Assets** | Fixed Assets | 6 | 5 | 4 | 1 |
| **Entry.Assets** | Asset Outbox Events | 4 | 3 | 3 | 0 |
| **Entry.Lease** | Lease Contracts | 6 | 5 | 4 | 1 |
| **Entry.Loan** | Loan Facilities | 6 | 5 | 4 | 1 |
| **Entry.Tax** | Tax / BAS Returns | 6 | 5 | 4 | 1 |
| **Entry.Projects** | Projects | 3 | 2 | 2 | 0 |
| **Entry.Projects** | Project Entries | 6 | 5 | 4 | 1 |
| **Entry.Projects** | Project Outbox Events | 4 | 3 | 3 | 0 |
| **Entry.Investments** | Securities | 3 | 2 | 2 | 0 |
| **Entry.Investments** | Investment Trades | 6 | 5 | 4 | 1 |
| **Entry.Investments** | Investment Outbox Events | 4 | 3 | 3 | 0 |
| **Settings / IAM** | Users & Access | 3 | 2 | 2 | 0 |
| **Settings / IAM** | Permission Graph | 2 | 1 | 1 | 0 |
| **Total** | **35 resource groups** | **177** | **142** | **114** | **28** |

---

## 3. Subrole Naming Conventions

- **No Access:** Empty capability set (`—`).
- **… Lookup:** `lookup` only — allows selecting the entity in dropdowns without opening its register.
- **… Viewer:** `lookup, read` — read-only access to registers, ledgers, and details.
- **… Administrator / Reconciler:** `lookup, read, manage` — master-data, period, or reconciliation administration.
- **… Preparer / Recorder / Drafter:** `lookup, read, create` (or `draft`) — Maker duty.
- **… Preparer & Editor:** `lookup, read, create, edit` — Maker duty with draft editing.
- **… Approver:** `lookup, read, approve` — Checker duty.
- **… Releaser:** `lookup, read, release` — Payment/transfer release duty.
- **… Reverser:** `lookup, read, void` — Reversal/void authority.
- **… Self-Approver / Self-Releaser / Full Operator *(SoD)*:** Combined incompatible duties carrying an explicit Separation of Duties conflict. Never presented as SoD-compliant; governed by organisation operating arrangement, residual-risk acknowledgement, and compensating controls.

---

## 4. Complete Module & Resource Subrole Catalogue

### 4.1 Entry.Books

#### Accounts (`books:account`) — 4 Subroles

| # | Subrole Name | Capabilities | External Prerequisite Subroles | SoD Status | Purpose |
|---:|---|---|---|---|---|
| 1 | No Access | `—` | None | Clean | No access to Chart of Accounts |
| 2 | Account Lookup | `lookup` | None | Clean | Pick GL accounts in dropdowns |
| 3 | Account Viewer | `lookup`, `read` | None | Clean | View Chart of Accounts and account details |
| 4 | Chart of Accounts Administrator | `lookup`, `read`, `manage` | None | Clean | Create, edit, and archive GL accounts |

#### Tax Codes (`books:tax_code`) — 2 Subroles

| # | Subrole Name | Capabilities | External Prerequisite Subroles | SoD Status | Purpose |
|---:|---|---|---|---|---|
| 1 | No Access | `—` | None | Clean | No access to tax code selector |
| 2 | Tax Code Lookup | `lookup` | None | Clean | Pick tax codes on journals, bills, invoices, assets, leases, and tax returns |

#### Journals (`books:journal`) — 10 Subroles

| # | Subrole Name | Capabilities | External Prerequisite Subroles | SoD Status | Purpose |
|---:|---|---|---|---|---|
| 1 | No Access | `—` | None | Clean | No access to journals |
| 2 | Journal Lookup | `lookup` | None | Clean | Reference journal IDs in cross-links |
| 3 | Journal Viewer | `lookup`, `read` | None | Clean | View posted and draft journals |
| 4 | Journal Preparer | `lookup`, `read`, `create` | Account Lookup, Tax Code Lookup | Clean | Draft and submit journals (Maker) |
| 5 | Journal Approver | `lookup`, `read`, `approve` | None | Clean | Review and approve journals (Checker) |
| 6 | Journal Reverser | `lookup`, `read`, `void` | None | Clean | Void or reverse posted journals |
| 7 | Journal Approver & Reverser | `lookup`, `read`, `approve`, `void` | None | Clean | Approve and void/reverse journals without creating them |
| 8 | Journal Self-Approver *(SoD)* | `lookup`, `read`, `create`, `approve` | Account Lookup, Tax Code Lookup | **Conflict** (`create ↔ approve`) | Create and approve own journals |
| 9 | Journal Self-Reverser *(SoD)* | `lookup`, `read`, `create`, `void` | Account Lookup, Tax Code Lookup | **Conflict** (`create ↔ void`) | Create and void/reverse own journals |
| 10 | Journal Full Operator *(SoD)* | `lookup`, `read`, `create`, `approve`, `void` | Account Lookup, Tax Code Lookup | **Conflict** (`create ↔ approve`, `create ↔ void`) | Full journal lifecycle control |

#### Accounting Periods (`books:period`) — 2 Subroles

| # | Subrole Name | Capabilities | External Prerequisite Subroles | SoD Status | Purpose |
|---:|---|---|---|---|---|
| 1 | No Access | `—` | None | Clean | No period close control |
| 2 | Period Close Administrator | `manage` | Journal Viewer | Clean | Open, close, and lock accounting periods |

---

### 4.2 Entry.Treasury

#### Bank Accounts (`treasury:account`) — 3 Subroles

| # | Subrole Name | Capabilities | External Prerequisite Subroles | SoD Status | Purpose |
|---:|---|---|---|---|---|
| 1 | No Access | `—` | None | Clean | No bank account visibility |
| 2 | Bank Account Lookup | `lookup` | None | Clean | Select bank accounts on payments, receipts, payroll, loans, and trades |
| 3 | Bank Account Viewer | `lookup`, `read` | None | Clean | View bank account balances and register |

#### Bank Statements (`treasury:statement`) — 4 Subroles

| # | Subrole Name | Capabilities | External Prerequisite Subroles | SoD Status | Purpose |
|---:|---|---|---|---|---|
| 1 | No Access | `—` | None | Clean | No statement access |
| 2 | Bank Statement Lookup | `lookup` | None | Clean | Reference bank statements |
| 3 | Bank Statement Viewer | `lookup`, `read` | None | Clean | View imported bank statements and reconciliation status |
| 4 | Bank Statement Reconciler | `lookup`, `read`, `manage` | None | Clean | Import statements and perform bank reconciliations |

#### Bank Transfers (`treasury:transfer`) — 6 Subroles

| # | Subrole Name | Capabilities | External Prerequisite Subroles | SoD Status | Purpose |
|---:|---|---|---|---|---|
| 1 | No Access | `—` | None | Clean | No transfer access |
| 2 | Bank Transfer Lookup | `lookup` | None | Clean | Reference bank transfers |
| 3 | Bank Transfer Viewer | `lookup`, `read` | None | Clean | View bank transfer history |
| 4 | Bank Transfer Preparer | `lookup`, `read`, `create` | Bank Account Lookup | Clean | Draft and initiate bank transfers (Maker) |
| 5 | Bank Transfer Releaser | `lookup`, `read`, `release` | Bank Account Lookup | Clean | Authorise and release bank transfers (Releaser) |
| 6 | Bank Transfer Self-Releaser *(SoD)* | `lookup`, `read`, `create`, `release` | Bank Account Lookup | **Conflict** (`create ↔ release`) | Draft and release own bank transfers |

---

### 4.3 Entry.Payables

#### Suppliers (`payables:supplier`) — 4 Subroles

| # | Subrole Name | Capabilities | External Prerequisite Subroles | SoD Status | Purpose |
|---:|---|---|---|---|---|
| 1 | No Access | `—` | None | Clean | No supplier access |
| 2 | Supplier Lookup | `lookup` | None | Clean | Pick suppliers when entering bills |
| 3 | Supplier Viewer | `lookup`, `read` | None | Clean | View supplier master records |
| 4 | Supplier Administrator | `lookup`, `read`, `manage` | None | Clean | Create, edit, and maintain supplier master data & bank details |

#### Supplier Bills (`payables:bill`) — 8 Subroles

| # | Subrole Name | Capabilities | External Prerequisite Subroles | SoD Status | Purpose |
|---:|---|---|---|---|---|
| 1 | No Access | `—` | None | Clean | No supplier bill access |
| 2 | Supplier Bill Lookup | `lookup` | None | Clean | Reference bills when drafting or releasing payment batches |
| 3 | Supplier Bill Viewer | `lookup`, `read` | None | Clean | View supplier bills and status |
| 4 | Supplier Bill Preparer | `lookup`, `read`, `create` | Supplier Lookup, Books: Tax Code Lookup, Projects: Project Lookup | Clean | Enter new supplier bills (Maker) |
| 5 | Supplier Bill Preparer & Editor | `lookup`, `read`, `create`, `edit` | Supplier Lookup, Books: Tax Code Lookup, Projects: Project Lookup | Clean | Enter and amend draft supplier bills (Maker) |
| 6 | Supplier Bill Approver | `lookup`, `read`, `approve` | None | Clean | Approve supplier bills for payment (Checker) |
| 7 | Supplier Bill Self-Approver *(SoD)* | `lookup`, `read`, `create`, `approve` | Supplier Lookup, Books: Tax Code Lookup, Projects: Project Lookup | **Conflict** (`create ↔ approve`) | Create and approve own bills |
| 8 | Supplier Bill Full Operator *(SoD)* | `lookup`, `read`, `create`, `edit`, `approve` | Supplier Lookup, Books: Tax Code Lookup, Projects: Project Lookup | **Conflict** (`create ↔ approve`, `edit ↔ approve`) | Create, edit, and approve own bills |

#### Payment Batches (`payables:batch`) — 6 Subroles

| # | Subrole Name | Capabilities | External Prerequisite Subroles | SoD Status | Purpose |
|---:|---|---|---|---|---|
| 1 | No Access | `—` | None | Clean | No payment batch access |
| 2 | Payment Batch Lookup | `lookup` | None | Clean | Reference payment batches |
| 3 | Payment Batch Viewer | `lookup`, `read` | None | Clean | View payment batches and remittance details |
| 4 | Payment Batch Drafter | `lookup`, `read`, `draft` | Supplier Bill Lookup, Treasury: Bank Account Lookup | Clean | Assemble payment runs from approved bills (Maker) |
| 5 | Payment Batch Releaser | `lookup`, `read`, `release` | Supplier Bill Lookup, Treasury: Bank Account Lookup | Clean | Release payment batches / ABA files (Releaser) |
| 6 | Payment Batch Self-Releaser *(SoD)* | `lookup`, `read`, `draft`, `release` | Supplier Bill Lookup, Treasury: Bank Account Lookup | **Conflict** (`draft ↔ release`) | Draft and release own payment batches |

#### Payables Outbox Events (`payables:outbox`) — 4 Subroles

| # | Subrole Name | Capabilities | External Prerequisite Subroles | SoD Status | Purpose |
|---:|---|---|---|---|---|
| 1 | No Access | `—` | None | Clean | No Payables outbox visibility |
| 2 | Payables Outbox Event Lookup | `lookup` | None | Clean | Reference Payables outbox events |
| 3 | Payables Outbox Event Viewer | `lookup`, `read` | None | Clean | Inspect Payables outbox delivery state |
| 4 | Payables Outbox Event Releaser | `lookup`, `read`, `release` | None | Clean | Dispatch or recover eligible immutable Payables Books outbox events only (Releaser) |

---

### 4.4 Entry.Receivables

#### Customers (`receivables:customer`) — 4 Subroles

| # | Subrole Name | Capabilities | External Prerequisite Subroles | SoD Status | Purpose |
|---:|---|---|---|---|---|
| 1 | No Access | `—` | None | Clean | No customer access |
| 2 | Customer Lookup | `lookup` | None | Clean | Pick customers when creating invoices |
| 3 | Customer Viewer | `lookup`, `read` | None | Clean | View customer master records and balances |
| 4 | Customer Administrator | `lookup`, `read`, `manage` | None | Clean | Create, edit, and maintain customer master data |

#### Customer Invoices (`receivables:invoice`) — 6 Subroles

| # | Subrole Name | Capabilities | External Prerequisite Subroles | SoD Status | Purpose |
|---:|---|---|---|---|---|
| 1 | No Access | `—` | None | Clean | No invoice access |
| 2 | Customer Invoice Lookup | `lookup` | None | Clean | Reference invoices when allocating receipts |
| 3 | Customer Invoice Viewer | `lookup`, `read` | None | Clean | View customer invoices and ageing |
| 4 | Customer Invoice Preparer | `lookup`, `read`, `create` | Customer Lookup, Books: Tax Code Lookup | Clean | Draft and issue customer invoices (Maker) |
| 5 | Customer Invoice Approver | `lookup`, `read`, `approve` | None | Clean | Review and approve customer invoices (Checker) |
| 6 | Customer Invoice Self-Approver *(SoD)* | `lookup`, `read`, `create`, `approve` | Customer Lookup, Books: Tax Code Lookup | **Conflict** (`create ↔ approve`) | Create and approve own customer invoices |

#### Credit Limits (`receivables:credit_limit`) — 17 Subroles

*Only **6** active subroles are SoD-clean; the remaining **10** are SoD-flagged combinations of Policy Admin, Exception Preparer, and Override Approver.*

| # | Subrole Name | Capabilities | External Prerequisite Subroles | SoD Status | Purpose |
|---:|---|---|---|---|---|
| 1 | No Access | `—` | None | Clean | No credit limit policy visibility |
| 2 | Credit Policy Viewer | `read_policy` | None | Clean | View customer credit limits and policy thresholds |
| 3 | Credit Policy Administrator | `read_policy`, `manage_policy` | None | Clean | Configure credit limit policies and thresholds |
| 4 | Credit Warning Acknowledger | `read_policy`, `acknowledge_warning` | Customer Invoice Preparer | Clean | Acknowledge soft credit-limit warnings during invoicing |
| 5 | Credit Exception Preparer | `read_policy`, `prepare_exception` | Customer Invoice Preparer | Clean | Prepare formal credit-limit exception requests |
| 6 | Credit Warning & Exception Preparer | `read_policy`, `acknowledge_warning`, `prepare_exception` | Customer Invoice Preparer | Clean | Acknowledge soft warnings and submit formal exception requests |
| 7 | Credit Override Approver | `read_policy`, `approve_override` | Customer Invoice Viewer | Clean | Independently approve or reject credit-limit overrides |
| 8 | Credit Policy Admin + Warning Acknowledger *(SoD)* | `read_policy`, `manage_policy`, `acknowledge_warning` | Customer Invoice Preparer | **Conflict** (`manage_policy ↔ acknowledge_warning`) | Set credit policy and acknowledge own warnings |
| 9 | Credit Policy Admin + Exception Preparer *(SoD)* | `read_policy`, `manage_policy`, `prepare_exception` | Customer Invoice Preparer | **Conflict** (`manage_policy ↔ prepare_exception`) | Set credit policy and prepare own exceptions |
| 10 | Credit Policy Admin + Warning & Exception Preparer *(SoD)* | `read_policy`, `manage_policy`, `acknowledge_warning`, `prepare_exception` | Customer Invoice Preparer | **Conflict** (`manage_policy ↔ acknowledge_warning`, `manage_policy ↔ prepare_exception`) | Set credit policy and handle warnings/exceptions |
| 11 | Credit Policy Admin + Override Approver *(SoD)* | `read_policy`, `manage_policy`, `approve_override` | Customer Invoice Viewer | **Conflict** (`manage_policy ↔ approve_override`) | Set credit policy and approve overrides |
| 12 | Credit Warning Self-Overrider *(SoD)* | `read_policy`, `acknowledge_warning`, `approve_override` | Customer Invoice Preparer | **Conflict** (`acknowledge_warning ↔ approve_override`) | Acknowledge warnings and approve own overrides |
| 13 | Credit Exception Self-Approver *(SoD)* | `read_policy`, `prepare_exception`, `approve_override` | Customer Invoice Preparer | **Conflict** (`prepare_exception ↔ approve_override`) | Prepare and approve own credit exceptions |
| 14 | Credit Warning, Exception & Override Operator *(SoD)* | `read_policy`, `acknowledge_warning`, `prepare_exception`, `approve_override` | Customer Invoice Preparer | **Conflict** (`acknowledge_warning ↔ approve_override`, `prepare_exception ↔ approve_override`) | Full operational credit exception handling without policy admin |
| 15 | Credit Policy Admin + Warning Self-Overrider *(SoD)* | `read_policy`, `manage_policy`, `acknowledge_warning`, `approve_override` | Customer Invoice Preparer | **Conflict** (3 pairs) | Policy admin + warning acknowledgement + override approval |
| 16 | Credit Policy Admin + Exception Self-Approver *(SoD)* | `read_policy`, `manage_policy`, `prepare_exception`, `approve_override` | Customer Invoice Preparer | **Conflict** (3 pairs) | Policy admin + exception prep + override approval |
| 17 | Credit Limit Full Operator *(SoD)* | `read_policy`, `manage_policy`, `acknowledge_warning`, `prepare_exception`, `approve_override` | Customer Invoice Preparer | **Conflict** (5 pairs) | Unrestricted credit policy, exception, and override control |

#### Customer Receipts (`receivables:receipt`) — 4 Subroles

| # | Subrole Name | Capabilities | External Prerequisite Subroles | SoD Status | Purpose |
|---:|---|---|---|---|---|
| 1 | No Access | `—` | None | Clean | No receipt access |
| 2 | Customer Receipt Lookup | `lookup` | None | Clean | Reference customer receipts |
| 3 | Customer Receipt Viewer | `lookup`, `read` | None | Clean | View customer payments and allocations |
| 4 | Customer Receipt Recorder | `lookup`, `read`, `create` | Customer Invoice Lookup, Treasury: Bank Account Lookup | Clean | Record and allocate customer receipts |

#### Receivables Outbox Events (`receivables:outbox`) — 4 Subroles

| # | Subrole Name | Capabilities | External Prerequisite Subroles | SoD Status | Purpose |
|---:|---|---|---|---|---|
| 1 | No Access | `—` | None | Clean | No Receivables outbox visibility |
| 2 | Receivables Outbox Event Lookup | `lookup` | None | Clean | Reference Receivables outbox events |
| 3 | Receivables Outbox Event Viewer | `lookup`, `read` | None | Clean | Inspect Receivables outbox delivery state |
| 4 | Receivables Outbox Event Releaser | `lookup`, `read`, `release` | None | Clean | Dispatch or recover eligible immutable Receivables Books outbox events only (Releaser) |

---

### 4.5 Entry.Stock

#### Inventory Items (`stock:item`) — 4 Subroles

| # | Subrole Name | Capabilities | External Prerequisite Subroles | SoD Status | Purpose |
|---:|---|---|---|---|---|
| 1 | No Access | `—` | None | Clean | No inventory item access |
| 2 | Inventory Item Lookup | `lookup` | None | Clean | Pick items on stock movements and project entries |
| 3 | Inventory Item Viewer | `lookup`, `read` | None | Clean | View item catalogue and stock on hand |
| 4 | Inventory Item Administrator | `lookup`, `read`, `manage` | None | Clean | Create, edit, and maintain item master records |

#### Locations (`stock:location`) — 2 Subroles

| # | Subrole Name | Capabilities | External Prerequisite Subroles | SoD Status | Purpose |
|---:|---|---|---|---|---|
| 1 | No Access | `—` | None | Clean | No warehouse/location access |
| 2 | Location Lookup | `lookup` | None | Clean | Select stock locations/warehouses on stock movements |

#### Stock Movements (`stock:movement`) — 10 Subroles

| # | Subrole Name | Capabilities | External Prerequisite Subroles | SoD Status | Purpose |
|---:|---|---|---|---|---|
| 1 | No Access | `—` | None | Clean | No stock movement access |
| 2 | Stock Movement Lookup | `lookup` | None | Clean | Reference stock movement records |
| 3 | Stock Movement Viewer | `lookup`, `read` | None | Clean | View stock receipts, issues, transfers, and counts |
| 4 | Stock Movement Recorder | `lookup`, `read`, `create` | Inventory Item Lookup, Location Lookup | Clean | Record stock movements and counts (Maker) |
| 5 | Stock Movement Approver | `lookup`, `read`, `approve` | None | Clean | Review and approve stock adjustments/movements (Checker) |
| 6 | Stock Movement Reverser | `lookup`, `read`, `void` | Inventory Item Viewer | Clean | Initiate a Stock-owned compensation for an eligible posted movement; no Books journal authority |
| 7 | Stock Movement Approver & Reverser | `lookup`, `read`, `approve`, `void` | Inventory Item Viewer | Clean | Approve stock movements and initiate eligible Stock corrections |
| 8 | Stock Movement Self-Approver *(SoD)* | `lookup`, `read`, `create`, `approve` | Inventory Item Lookup, Location Lookup | **Conflict** (`create ↔ approve`) | Record and approve own stock movements |
| 9 | Stock Movement Self-Reverser *(SoD)* | `lookup`, `read`, `create`, `void` | Inventory Item Lookup, Location Lookup, Inventory Item Viewer | **Conflict** (`create ↔ void`) | Record movements and reverse own posted movements |
| 10 | Stock Movement Full Operator *(SoD)* | `lookup`, `read`, `create`, `approve`, `void` | Inventory Item Lookup, Location Lookup, Inventory Item Viewer | **Conflict** (`create ↔ approve`, `create ↔ void`) | Record, approve, and reverse Stock movements with explicit SoD conflict |

---

### 4.6 Entry.Pay

#### Employees (`payroll:employee`) — 4 Subroles

| # | Subrole Name | Capabilities | External Prerequisite Subroles | SoD Status | Purpose |
|---:|---|---|---|---|---|
| 1 | No Access | `—` | None | Clean | No employee access |
| 2 | Employee Lookup | `lookup` | None | Clean | Pick employees when preparing pay runs |
| 3 | Employee Viewer | `lookup`, `read` | None | Clean | View employee payroll profiles |
| 4 | Employee Payroll Administrator | `lookup`, `read`, `manage` | None | Clean | Onboard and maintain employee pay rates, tax, super, and bank details |

#### Pay Runs (`payroll:run`) — 6 Subroles

| # | Subrole Name | Capabilities | External Prerequisite Subroles | SoD Status | Purpose |
|---:|---|---|---|---|---|
| 1 | No Access | `—` | None | Clean | No pay run access |
| 2 | Pay Run Lookup | `lookup` | None | Clean | Reference pay runs |
| 3 | Pay Run Viewer | `lookup`, `read` | None | Clean | View pay run summaries and payslips |
| 4 | Pay Run Preparer | `lookup`, `read`, `create` | Employee Lookup, Treasury: Bank Account Lookup | Clean | Prepare and calculate pay runs (Maker) |
| 5 | Pay Run Approver | `lookup`, `read`, `approve` | None | Clean | Finalise and approve pay runs for posting/STP (Checker) |
| 6 | Pay Run Self-Approver *(SoD)* | `lookup`, `read`, `create`, `approve` | Employee Lookup, Treasury: Bank Account Lookup | **Conflict** (`create ↔ approve`) | Prepare and approve own pay runs |

---

### 4.7 Entry.Assets

#### Fixed Assets (`assets:asset`) — 6 Subroles

| # | Subrole Name | Capabilities | External Prerequisite Subroles | SoD Status | Purpose |
|---:|---|---|---|---|---|
| 1 | No Access | `—` | None | Clean | No fixed asset access |
| 2 | Fixed Asset Lookup | `lookup` | None | Clean | Reference fixed assets |
| 3 | Fixed Asset Viewer | `lookup`, `read` | None | Clean | View fixed asset register and depreciation schedules |
| 4 | Fixed Asset Preparer | `lookup`, `read`, `create` | Books: Tax Code Lookup | Clean | Register new assets and draft disposals/depreciation (Maker) |
| 5 | Fixed Asset Approver | `lookup`, `read`, `approve` | None | Clean | Approve asset additions, depreciation, and disposals (Checker) |
| 6 | Fixed Asset Self-Approver *(SoD)* | `lookup`, `read`, `create`, `approve` | Books: Tax Code Lookup | **Conflict** (`create ↔ approve`) | Create and approve own fixed asset entries |

#### Asset Outbox Events (`assets:outbox`) — 4 Subroles

| # | Subrole Name | Capabilities | External Prerequisite Subroles | SoD Status | Purpose |
|---:|---|---|---|---|---|
| 1 | No Access | `—` | None | Clean | No Assets outbox visibility |
| 2 | Asset Outbox Event Lookup | `lookup` | None | Clean | Reference Assets outbox events |
| 3 | Asset Outbox Event Viewer | `lookup`, `read` | None | Clean | Inspect Assets outbox delivery state |
| 4 | Asset Outbox Event Releaser | `lookup`, `read`, `release` | None | Clean | Dispatch or recover eligible immutable Assets Books outbox events only (Releaser) |

---

### 4.8 Entry.Lease

#### Lease Contracts (`leases:contract`) — 6 Subroles

| # | Subrole Name | Capabilities | External Prerequisite Subroles | SoD Status | Purpose |
|---:|---|---|---|---|---|
| 1 | No Access | `—` | None | Clean | No lease contract access |
| 2 | Lease Contract Lookup | `lookup` | None | Clean | Reference lease contracts |
| 3 | Lease Contract Viewer | `lookup`, `read` | None | Clean | View lease register and AASB 16 / IFRS 16 schedules |
| 4 | Lease Contract Preparer | `lookup`, `read`, `create` | Books: Tax Code Lookup | Clean | Draft new lease contracts and modifications (Maker) |
| 5 | Lease Contract Approver | `lookup`, `read`, `approve` | None | Clean | Approve lease contracts and schedules (Checker) |
| 6 | Lease Contract Self-Approver *(SoD)* | `lookup`, `read`, `create`, `approve` | Books: Tax Code Lookup | **Conflict** (`create ↔ approve`) | Create and approve own lease contracts |

---

### 4.9 Entry.Loan

#### Loan Facilities (`loans:facility`) — 6 Subroles

| # | Subrole Name | Capabilities | External Prerequisite Subroles | SoD Status | Purpose |
|---:|---|---|---|---|---|
| 1 | No Access | `—` | None | Clean | No loan facility access |
| 2 | Loan Facility Lookup | `lookup` | None | Clean | Reference loan facilities |
| 3 | Loan Facility Viewer | `lookup`, `read` | None | Clean | View loan facilities and amortisation schedules |
| 4 | Loan Facility Preparer | `lookup`, `read`, `create` | Treasury: Bank Account Lookup | Clean | Set up loan facilities and draft drawdowns/repayments (Maker) |
| 5 | Loan Facility Approver | `lookup`, `read`, `approve` | None | Clean | Approve loan facilities and schedule postings (Checker) |
| 6 | Loan Facility Self-Approver *(SoD)* | `lookup`, `read`, `create`, `approve` | Treasury: Bank Account Lookup | **Conflict** (`create ↔ approve`) | Create and approve own loan facility entries |

---

### 4.10 Entry.Tax

#### Tax / BAS Returns (`tax:return`) — 6 Subroles

| # | Subrole Name | Capabilities | External Prerequisite Subroles | SoD Status | Purpose |
|---:|---|---|---|---|---|
| 1 | No Access | `—` | None | Clean | No tax/BAS return access |
| 2 | Tax Return Lookup | `lookup` | None | Clean | Reference tax/BAS returns |
| 3 | Tax Return Viewer | `lookup`, `read` | None | Clean | View BAS/IAS and tax return calculations |
| 4 | Tax Return Preparer | `lookup`, `read`, `create` | Books: Tax Code Lookup | Clean | Prepare draft BAS/IAS and tax returns (Maker) |
| 5 | Tax Return Approver | `lookup`, `read`, `approve` | None | Clean | Review and approve tax returns for lodgement (Checker) |
| 6 | Tax Return Self-Approver *(SoD)* | `lookup`, `read`, `create`, `approve` | Books: Tax Code Lookup | **Conflict** (`create ↔ approve`) | Prepare and approve own tax returns |

---

### 4.11 Entry.Projects

#### Projects (`projects:project`) — 3 Subroles

| # | Subrole Name | Capabilities | External Prerequisite Subroles | SoD Status | Purpose |
|---:|---|---|---|---|---|
| 1 | No Access | `—` | None | Clean | No project access |
| 2 | Project Lookup | `lookup` | None | Clean | Tag bills and project entries with project codes |
| 3 | Project Viewer | `lookup`, `read` | None | Clean | View project registers, budgets, and profitability |

#### Project Entries (`projects:entry`) — 6 Subroles

| # | Subrole Name | Capabilities | External Prerequisite Subroles | SoD Status | Purpose |
|---:|---|---|---|---|---|
| 1 | No Access | `—` | None | Clean | No project entry access |
| 2 | Project Entry Lookup | `lookup` | None | Clean | Reference project cost/time entries |
| 3 | Project Entry Viewer | `lookup`, `read` | None | Clean | View project time, expense, and stock allocations |
| 4 | Project Entry Preparer | `lookup`, `read`, `create` | Project Lookup, Stock: Inventory Item Lookup | Clean | Record project entries (Maker) |
| 5 | Project Entry Approver | `lookup`, `read`, `approve` | None | Clean | Approve project entries for costing/billing (Checker) |
| 6 | Project Entry Self-Approver *(SoD)* | `lookup`, `read`, `create`, `approve` | Project Lookup, Stock: Inventory Item Lookup | **Conflict** (`create ↔ approve`) | Record and approve own project entries |

#### Project Outbox Events (`projects:outbox`) — 4 Subroles

| # | Subrole Name | Capabilities | External Prerequisite Subroles | SoD Status | Purpose |
|---:|---|---|---|---|---|
| 1 | No Access | `—` | None | Clean | No Projects outbox visibility |
| 2 | Project Outbox Event Lookup | `lookup` | None | Clean | Reference Projects outbox events |
| 3 | Project Outbox Event Viewer | `lookup`, `read` | None | Clean | Inspect Projects outbox delivery state |
| 4 | Project Outbox Event Releaser | `lookup`, `read`, `release` | None | Clean | Dispatch or recover eligible immutable Projects Books outbox events only (Releaser) |

---

### 4.12 Entry.Investments

#### Securities (`investments:security`) — 3 Subroles

| # | Subrole Name | Capabilities | External Prerequisite Subroles | SoD Status | Purpose |
|---:|---|---|---|---|---|
| 1 | No Access | `—` | None | Clean | No security master access |
| 2 | Security Lookup | `lookup` | None | Clean | Pick securities when recording investment trades |
| 3 | Security Viewer | `lookup`, `read` | None | Clean | View portfolio securities and holdings |

#### Investment Trades (`investments:trade`) — 6 Subroles

| # | Subrole Name | Capabilities | External Prerequisite Subroles | SoD Status | Purpose |
|---:|---|---|---|---|---|
| 1 | No Access | `—` | None | Clean | No investment trade access |
| 2 | Investment Trade Lookup | `lookup` | None | Clean | Reference investment trade records |
| 3 | Investment Trade Viewer | `lookup`, `read` | None | Clean | View trade history, corporate actions, and CGT lots |
| 4 | Investment Trade Preparer | `lookup`, `read`, `create` | Security Lookup, Treasury: Bank Account Lookup | Clean | Record buy/sell/distribution trades (Maker) |
| 5 | Investment Trade Approver | `lookup`, `read`, `approve` | None | Clean | Approve investment trades for posting (Checker) |
| 6 | Investment Trade Self-Approver *(SoD)* | `lookup`, `read`, `create`, `approve` | Security Lookup, Treasury: Bank Account Lookup | **Conflict** (`create ↔ approve`) | Record and approve own investment trades |

#### Investment Outbox Events (`investments:outbox`) — 4 Subroles

| # | Subrole Name | Capabilities | External Prerequisite Subroles | SoD Status | Purpose |
|---:|---|---|---|---|---|
| 1 | No Access | `—` | None | Clean | No Investments outbox visibility |
| 2 | Investment Outbox Event Lookup | `lookup` | None | Clean | Reference Investments outbox events |
| 3 | Investment Outbox Event Viewer | `lookup`, `read` | None | Clean | Inspect Investments outbox delivery state |
| 4 | Investment Outbox Event Releaser | `lookup`, `read`, `release` | None | Clean | Dispatch or recover eligible immutable Investments Books outbox events only (Releaser) |

---

### 4.13 Settings / IAM *(Admin Duty Plane Only)*

*Operational custom roles cannot include `settings:*` subroles (`ADR-0005`, `ADR-0033`).*

#### Users & Access (`settings:iam`) — 3 Subroles

| # | Subrole Name | Capabilities | External Prerequisite Subroles | SoD Status | Purpose |
|---:|---|---|---|---|---|
| 1 | No Access | `—` | None | Clean | No IAM visibility |
| 2 | Access Viewer | `read` | None | Clean | View users, roles, and effective access |
| 3 | Access Administrator | `read`, `manage` | None | Clean | Manage users, role assignments, and custom roles |

#### Permission Graph (`settings:dag`) — 2 Subroles

| # | Subrole Name | Capabilities | External Prerequisite Subroles | SoD Status | Purpose |
|---:|---|---|---|---|---|
| 1 | No Access | `—` | None | Clean | No permission graph diagnostics access |
| 2 | Permission Graph Auditor | `read` | Access Viewer | Clean | Inspect DAG diagnostics, SoD matrices, and projection traces |


### Stock Resource Subroles

**Current enforcement boundary:** The canonical catalogue defines available Stock subroles, but this does not mean every Stock endpoint enforces them. Current route enforcement covers item/movement reads, posted-movement reversal and outbox inspection/recovery. Item creation and purchase/sale/count retain the legacy `journal.create` guard; consumables, warehouse, adjustment, landed-cost and reconciliation routes are authenticated-only. See the Entry.Stock API route-gate table for the exact current state. (ADR-0035)

- `stock:item:viewer` — includes Stock item read/lookup and authorises item inspection.
- `stock:movement:viewer` — includes Stock movement read/lookup and authorises immutable movement-history inspection.
- `stock:movement:reverser` — includes `stock:movement:void`, movement read/lookup and Stock item read/lookup prerequisites. It authorises initiation of a supported Stock correction and the Stock reads required to select/inspect the item; it contains no Books journal capabilities.
- `stock:outbox:viewer` — includes `stock:outbox:read` plus outbox lookup prerequisites. It authorises inspection only.
- `stock:outbox:releaser` — includes `stock:outbox:release` plus outbox read/lookup prerequisites. It authorises dispatch/replay of eligible immutable Stock outbox events only; it cannot reverse or create movements.

Combined movement subroles remain subject to the normal `G_sod` conflicts. A role combining movement creation with reversal can carry maker/checker conflicts. The outbox releaser is independent of the movement reverser and neither permission adds a cross-module prerequisite on `books:journal:create`.

### Books Outbox Dispatch Subroles (#1108)

Assets, Investments, Projects, Payables and Receivables each expose a dedicated Books outbox dispatch subrole:

- `<module>:outbox:viewer` — includes the module outbox `read`/`lookup` capabilities and authorises inspection only.
- `<module>:outbox:releaser` — includes the module outbox `release` capability plus `read`/`lookup` prerequisites. It authorises dispatch/recovery of eligible immutable Books-bound events only. It does not grant any module business capability (such as asset, trade, project-entry, payment-batch or invoice approval), any other module's subrole, or `books:journal:create`.

The outbox release capability is `backendOnly` and has no cross-module prerequisite. Business approval and operational recording subroles do not inherit outbox release authority.
