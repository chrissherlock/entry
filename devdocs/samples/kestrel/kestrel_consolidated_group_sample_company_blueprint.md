# Kestrel Consolidated Group: Contoso-Grade Flagship Sample Corporation Blueprint

This blueprint specifies **Kestrel Consolidated Group**, a multi-entity, multi-currency, Australian-headquartered clean-energy manufacturing, infrastructure contracting, and corporate treasury enterprise designed to exercise **every capability, module, accounting rule, tax regime, RBAC boundary, and reconciliation control** across Entry.

## 1. Corporate Identity, Background & Multi-Entity Group Topology

### 1.1 Corporate Background & Operating Model

**Kestrel Consolidated Group** is a mid-market Australian clean-energy industrial group—founded in 2016 in Newcastle, NSW—that designs, manufactures, and installs utility-scale Battery Energy Storage Systems (BESS) and high-voltage switchgear across eastern Australia and Southeast Asia. With illustrative consolidated annual revenue of **$52M–$58M AUD**, Kestrel is large enough to require multi-entity consolidation, syndicated debt, and an active corporate treasury, while remaining compact enough to seed deterministically in Entry.

* **Origin & Growth:** Started as a Newcastle electrical switchgear workshop (`KGM`), Kestrel expanded into turnkey grid-connection engineering (`KIP`, 2019) to capture utility EPC contracts in Queensland and NSW. In 2022, the founders restructured under a Sydney parent (`KHL`) to centralize banking, syndicated debt, and surplus-cash investments, and opened a Singapore procurement and distribution hub (`KPL`, 2023) to source lithium cells directly from Asian suppliers and sell into ASEAN markets.

* **Strategic Investment:** In November 2025, `KHL` acquired a 25% equity stake in **Southern Solar Storage Pty Ltd** (`SSS`, Adelaide, SA), a utility solar-plus-storage developer, to secure long-term equipment offtake agreements and exercise `AASB 128` equity-method accounting.

* **Workforce Scale:** The consolidated group employs **96 staff** across four operating entities (82 in Australia, 14 in Singapore), with an additional **28 staff** employed independently by equity-accounted associate `SSS` (off-payroll).

### 1.2 Multi-Entity Group Topology

Kestrel Consolidated Group operates across four controlled legal entities (forming an Australian Income Tax Consolidated Group for domestic subsidiaries) plus one equity-accounted associate (`AASB 128`).

| Entity Code | Legal Name | Jurisdiction & Base | Functional Ccy | Synthetic Tax ID | Tax Group Role | Core Operational & Ledger Purpose | 
| ----- | ----- | ----- | ----- | ----- | ----- | ----- | 
| **`KHL`** | Kestrel Holdings Ltd | Sydney, NSW (AU) | `AUD` | `ABN 91 000 000 018` | Head Company (Tax Consolidated) | Parent holding company, corporate treasury center, syndicated debt holder, FX hedging book, and institutional **Investments** portfolio. | 
| **`KGM`** | Kestrel Grid Manufacturing Pty Ltd | Newcastle, NSW (AU) | `AUD` | `ABN 92 000 000 026` | Subsidiary Member | Manufactures modular battery enclosures and switchgear. Drives **Stock**, **Assets**, **Lease** (`AASB 16`), **Payables**, **Payroll** (award shift workers), and domestic/export product sales. | 
| **`KIP`** | Kestrel Infrastructure Projects Pty Ltd | Brisbane, QLD (AU) | `AUD` | `ABN 93 000 000 034` | Subsidiary Member | Delivers utility-scale grid-connection EPC contracts. Drives **Projects** (`AASB 15` WIP/milestones), **Assets** (heavy fleet), **Payroll** (salaried engineers + timesheets), and QLD payroll tax grouping. | 
| **`KPL`** | Kestrel Pacific Pte Ltd | Singapore (SG) | `SGD` | `UEN 201900001K` | Controlled Foreign Company (`CFC`) | Regional Asian procurement and distribution hub. Tests multi-currency **Treasury** (`SGD`/`USD`/`AUD`), intercompany inventory transfers, **AASB 121** translation reserves (`OCI`), and **Div 775** FX realizations. | 
| **`SSS`** | Southern Solar Storage Pty Ltd | Adelaide, SA (AU) | `AUD` | `ABN 94 000 000 042` | 25% Associate (Non-Consolidated) | Unlisted associate held by `KHL` to showcase **AASB 128** equity-method accounting (initial cost, 25% share of profit/OCI, dividends reducing carrying value, impairment testing). | 

### 1.3 Group Headcount & Payroll Breakdown by Entity

*Illustrative annual taxable wage figures include base salary/wages, overtime, shift loadings, and employer superannuation guarantee.*

| Entity | Location & Jurisdiction | Headcount | Employment Mix | Est. Annual Taxable Wages | Primary Entry Modules Exercised | 
| ----- | ----- | ----- | ----- | ----- | ----- | 
| **Kestrel Holdings Ltd (`KHL`)** | Sydney, NSW | **14** | 14 Salaried (Exec, Finance, Treasury, Tax, Legal) | ~$2.35M AUD | `Treasury`, `Investments`, `Loan`, `Tax`, `GL`, `Lease` | 
| **Kestrel Grid Manufacturing Pty Ltd (`KGM`)** | Newcastle, NSW | **42** | 26 Award Shift Technicians, 8 Salaried Ops/Eng, 4 Warehouse, 4 Apprentices | ~$4.15M AUD | `Stock`, `Assets`, `Lease`, `Payables`, `Payroll`, `Projects` (Capex) | 
| **Kestrel Infrastructure Projects Pty Ltd (`KIP`)** | Brisbane, QLD | **26** | 18 Salaried Engineers/PMs, 6 Field Technicians, 2 Apprentices | ~$3.10M AUD | `Projects` (EPC), `Payroll` (Timesheets), `Assets` (Fleet/FBT), `Lease`, `Receivables` | 
| **Kestrel Pacific Pte Ltd (`KPL`)** | Singapore | **14** | 10 Salaried (Procurement, Sales, Logistics), 4 Warehouse | ~$1.25M SGD *(foreign)* | `Stock` (Weighted Avg), `Treasury` (`SGD`/`USD`), `Lease` (FX), `Payables`, `GL` (`AASB 121`) | 
| **Consolidated Group Total** | **AU + SG** | **96** | **58 Salaried, 32 Award/Field, 6 Apprentices** | **~$9.60M AUD** *(AU Group)* | **All 10 Routers + Consolidation** | 
| *Southern Solar Storage Pty Ltd (`SSS`)* | *Adelaide, SA (25% Assoc.)* | *28 (Off-Payroll)* | *Independent entity — not consolidated* | *N/A (Equity Method)* | *`Investments` (`AASB 128` only)* | 

### 1.4 Organisational Unit (OU) Hierarchy & Detailed Role Breakdown

Kestrel Consolidated Group is structured into **15 Organisational Units (OUs) / Cost Centers** across its four consolidated operating entities (**96 employees**), with a clear reporting hierarchy from the Group CEO down to shop-floor technicians and apprentices. See **Appendix A** for the complete 96-employee master roster.

#### Group Organisational Hierarchy

```
Kestrel Consolidated Group (96 Consolidated Staff)
├── KHL — Kestrel Holdings Ltd (14 | Sydney, NSW)
│   ├── KHL-110  Executive & Corporate (3)
│   ├── KHL-120  Group Finance & Tax (5)
│   ├── KHL-130  Treasury & Investments (3)
│   └── KHL-140  People, IT & Admin (3)
│
├── KGM — Kestrel Grid Manufacturing Pty Ltd (42 | Newcastle, NSW)
│   ├── KGM-210  Plant Management & Engineering (6)
│   ├── KGM-220  Production & Assembly (26)
│   ├── KGM-230  Supply Chain & Warehouse (6)
│   └── KGM-240  Apprenticeships (4)
│
├── KIP — Kestrel Infrastructure Projects Pty Ltd (26 | Brisbane, QLD)
│   ├── KIP-310  Project Management & Engineering (14)
│   ├── KIP-320  Field Commissioning & Fleet (8)
│   └── KIP-330  Commercial & Estimating (4)
│
└── KPL — Kestrel Pacific Pte Ltd (14 | Singapore)
    ├── KPL-410  Regional Management & Sales (5)
    ├── KPL-420  Regional Procurement (3)
    ├── KPL-430  Logistics & Warehouse (4)
    └── KPL-440  Local Finance & Admin (2)

[Equity-Accounted Associate — Off-Payroll]
└── SSS — Southern Solar Storage Pty Ltd (28 | Adelaide, SA | 25% Owned)
```

### 1.5 Multi-State Australian Payroll Tax & Seed Profile Design

Setting the Australian consolidated group at **82 employees (~$9.60M AUD taxable wages)** deliberately triggers realistic multi-state Australian payroll tax mechanics for `FY2026–27`:

* **NSW Grouped Apportionment (`KHL` + `KGM` = ~$6.50M NSW wages):** NSW applies a **$1,200,000** annual threshold and a **5.45%** rate. Because `KIP` pays interstate wages in Queensland, Entry apportions the NSW threshold proportionally ($\text{\$1.2M} \times \frac{\text{\$6.50M}}{\text{\$9.60M}} \approx \text{\$812.5k}$) and assigns it to a single Designated Group Employer (`KHL` or `KGM`).

* **QLD Higher Tier & Tapering Deduction (`KIP` = ~$3.10M QLD wages):** Because total Australian group wages (~$9.60M) exceed **$6.5M**, Queensland applies the higher **4.95%** rate (rather than 4.75%). The **$1,300,000** QLD deduction tapers by $1 for every $7 of Australian wages above $1.3M (reaching nil at $10.4M), while staying just under the **$10M** threshold for Queensland's 0.25% Mental Health Levy.

* **Apprentice Rebates & Foreign Exclusion:** `KIP`'s 2 QLD apprentices exercise Queensland's **50% apprentice/trainee payroll tax rebate**, `KGM`'s 4 NSW apprentices test NSW apprentice exemptions, and `KPL`'s 14 Singapore employees are excluded from Australian payroll tax and `STP`.

* **Seed Profiles:** A **Lightweight Dev Profile** seeds a 35-employee slice preserving all departmental ratios and the 7 named RBAC personas (<5 seconds), while the **Full Contoso Showcase Profile** seeds all 96 consolidated employees across 24 months (~45,000 ledger lines).

### 1.6 Cost Center & Profit Center Accounting

To support management P&L reporting, manufacturing unit costing, and project margin analysis alongside statutory financial statements, Kestrel enforces a two-dimensional **Cost Center (`cost_center_id`)** and **Profit Center (`profit_center_id`)** framework mapped directly to its 15 OUs.

#### A. Cost Center & Profit Center Classifications

| OU / Cost Center | Entity | Responsibility Type | Parent Profit Center | Functional Area | Cost Behavior & Recovery Role |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **`KHL-110`** Executive & Corporate | `KHL` | Corporate Cost Center | `PC-CORP` (Corporate HQ) | `CORPORATE` | Group executive & legal overhead; recovered via monthly intercompany management fees |
| **`KHL-120`** Group Finance & Tax | `KHL` | Corporate Cost Center | `PC-CORP` (Corporate HQ) | `FINANCE` | Shared finance, consolidation, and tax compliance; recovered via intercompany management fees |
| **`KHL-130`** Treasury & Investments | `KHL` | **Investment / Profit Center** | `PC-TREAS` (Group Treasury) | `FINANCE` | Owns corporate investment returns, interest income, FX hedging P&L, and syndicated debt cost |
| **`KHL-140`** People, IT & Admin | `KHL` | Corporate Cost Center | `PC-CORP` (Corporate HQ) | `CORPORATE` | Shared payroll, ERP/IT licensing, and Sydney office overhead; allocated by headcount |
| **`KGM-210`** Plant Mgmt & Engineering | `KGM` | Manufacturing Overhead CC | `PC-MFG` (Grid Manufacturing) | `MANUFACTURING` | Factory supervision & plant engineering; absorbed into manufacturing WIP via overhead recovery rate (R&D hours capitalized to Projects) |
| **`KGM-220`** Production & Assembly | `KGM` | **Direct Production CC** | `PC-MFG` (Grid Manufacturing) | `MANUFACTURING` | Direct labour, CNC depreciation, and factory lease; absorbed into BESS/switchgear COGS and Inventory |
| **`KGM-230`** Supply Chain & Warehouse | `KGM` | Manufacturing Overhead CC | `PC-MFG` (Grid Manufacturing) | `OPERATIONS` | Inbound freight, warehousing, and procurement; partially capitalized into Inventory landed cost |
| **`KGM-240`** Apprenticeships | `KGM` | Manufacturing Overhead CC | `PC-MFG` (Grid Manufacturing) | `MANUFACTURING` | Trade apprentice wages & TAFE training costs; absorbed into factory overhead pool |
| **`KIP-310`** Project Mgmt & Engineering | `KIP` | **Direct Delivery / Profit CC** | `PC-EPC` (Infrastructure EPC) | `ENGINEERING` | Billable engineer & PM labour absorbed directly into active `Projects` WBS codes |
| **`KIP-320`** Field Commissioning & Fleet | `KIP` | **Direct Delivery CC** | `PC-EPC` (Infrastructure EPC) | `ENGINEERING` | Field technician labour, commercial ute depreciation/lease, and FBT; charged to site projects |
| **`KIP-330`** Commercial & Estimating | `KIP` | Commercial Overhead CC | `PC-EPC` (Infrastructure EPC) | `COMMERCIAL` | Bid/tendering and contract administration; expensed as EPC division SG&A |
| **`KPL-410`** Regional Mgmt & Sales | `KPL` | **Revenue / Profit Center** | `PC-APAC` (ASEAN Distribution) | `COMMERCIAL` | ASEAN BESS sales revenue, sales commissions, and Singapore country management |
| **`KPL-420`** Regional Procurement | `KPL` | Service Cost Center | `PC-APAC` (ASEAN Distribution) | `OPERATIONS` | Asian OEM sourcing; recovered via intercompany procurement markup on `KPL` $\rightarrow$ `KGM` transfers |
| **`KPL-430`** Logistics & Warehouse | `KPL` | Logistics Cost Center | `PC-APAC` (ASEAN Distribution) | `OPERATIONS` | Tuas bonded warehouse lease (`SGD`) and container forwarding; allocated to landed cost & distribution |
| **`KPL-440`** Local Finance & Admin | `KPL` | Admin Cost Center | `PC-APAC` (ASEAN Distribution) | `FINANCE` | Singapore statutory accounting and office administration; expensed as `KPL` G&A |

#### B. GL Dimension Posting Rules

Entry's General Ledger validates dimensional completeness on every `ledger.batch-posted` event according to Chart of Accounts category:

| Account Category | `cost_center_id` | `profit_center_id` | `project_id` | Enforcement & Validation Rule |
| :--- | :---: | :---: | :---: | :--- |
| **Revenue (`4xxx`)** | Optional | **Mandatory** | Conditional | Mandatory `profit_center_id` (`PC-MFG`, `PC-EPC`, `PC-APAC`, `PC-TREAS`); `project_id` mandatory for `KIP` EPC milestone revenue |
| **COGS & Direct Project Costs (`5xxx`)** | **Mandatory** | Derived | Conditional | Must tag originating direct Cost Center (`KGM-220`, `KIP-310`, `KIP-320`); `profit_center_id` auto-derived from Cost Center master |
| **Operating Expenses & Payroll (`6xxx`)** | **Mandatory** | Derived | Optional | Every payroll line, AP opex bill, RoU depreciation, and asset depreciation must carry a valid active `cost_center_id` |
| **Finance Income / Expense & FX (`7xxx`)** | **Mandatory** | Derived | Not Allowed | Defaults to `KHL-130` (`PC-TREAS`) for group debt/investments/hedging, or entity finance CC for local bank/lease interest |
| **Balance Sheet — Cash, AP, AR, Tax, Equity (`1xxx`–`3xxx`)** | Not Allowed | Optional | Not Allowed | Posted at Legal Entity level only (avoids fragmenting trial balance control accounts across departments) |
| **Balance Sheet — Inventory, WIP & Fixed/RoU Assets (`12xx`–`15xx`)** | Optional | **Mandatory** | Conditional | Carries `profit_center_id` (and `project_id` for Capex/EPC WIP) to support Return-on-Capital-Employed (`ROCE`) by division |

#### C. Overhead Allocation & Recovery Mechanics

To prevent stranded corporate and factory overhead while keeping statutory consolidation clean, Kestrel runs three automated month-end allocation cycles:

1. **Corporate Management Fee Recharge (`KHL` $\rightarrow$ `KGM`, `KIP`, `KPL`):** At month-end, `KHL` aggregates eligible shared-service costs across `KHL-110`, `KHL-120`, and `KHL-140` and recharges them with an arm's-length 5% transfer-pricing markup based on a composite driver (60% revenue share / 40% headcount). Generates intercompany revenue in `KHL` and management fee expense in each subsidiary—automatically eliminated on group consolidation.
2. **Manufacturing Overhead Absorption (`KGM-210`, `KGM-230`, `KGM-240` $\rightarrow$ `Stock` WIP):** Factory supervision, warehouse operations, and apprentice overhead pools are absorbed into `KGM` BESS/switchgear work-in-progress using a standard machine/labour-hour recovery rate (`$48.50/direct labour hour`). Any monthly under- or over-absorbed variance clears directly to `KGM` COGS.
3. **EPC Project Labour & Fleet Burden (`KIP-310`, `KIP-320` $\rightarrow$ `Projects`):** Engineer timesheets post to `Projects` at a burdened hourly rate covering base salary, 12% SG, leave accruals, and QLD payroll tax, while `KIP-320` commercial ute lease/depreciation and FBT costs recover into active site projects via a daily field-fleet charge-out rate.

## 2. Master Module & Functionality Mapping

### 2.1 Capability Coverage Across All 10 Entry Routers + Core Ledger

| Entry Module | Active Entities | Authorized Personas (`requireAppAccess`) | Kestrel Business Scenario & Seeded Data | Module Functionality Exercised | GL, Tax & Cross-Module Integration | 
| ----- | ----- | ----- | ----- | ----- | ----- | 
| **Lease** *(Established Router)* | `KHL`, `KGM`, `KIP`, `KPL` | Sarah Vance, David Chen, Elena Rostova (RO) | 7 contracts across property, plant/equipment, vehicles, sublease, and FX: Newcastle factory (`KGM`), Sydney CBD HQ (`KHL` with IDC/incentives/CPI), Newcastle Bay B sublease (`KGM`), Tuas warehouse (`KPL` in `SGD`), forklift/crane bundle (`KGM` with purchase option & maintenance split), Brisbane site office & ute fleet (`KIP` with early termination), and low-value printer exemption (`KHL`) | Complete `AASB 16` RoU formula, Current/Non-Current reclassification, full contract modifications (terminations, extensions, mass CPI), sublease/lessor accounting, `AASB 121` FX liability remeasurement, `IBR` curve lookup, What-If simulator, invoice verification, critical-date alerts, and AASB 16 disclosure pack | Auto-syncs RoU assets to **Assets**; posts monthly interest/depreciation & FX to GL; feeds **Tax** `DTA`/`DTL` workpapers and `FBT`; verifies landlord bills in **Payables** and settles rent via **Treasury** | 
| **Loan** *(Established Router)* | `KHL`, `KIP` | Sarah Vance, David Chen, Priya Nair, Elena Rostova (RO) | `$15M` syndicated floating-rate facility at `KHL` (`BBSW + 215 bps`, quarterly interest, `$180k` upfront establishment fee), `$2M` green equipment chattel mortgage at `KIP`, and `$3.5M` `KHL` $\rightarrow$ `KGM` intercompany loan | Effective Interest Rate (`EIR`) amortization of borrowing costs (`AASB 9`), floating-rate interest resets, principal/interest split schedules, accrued interest at period-end, and covenant ratio tracking | Posts debt service payments via **Treasury**; eliminates intercompany loan and interest on group consolidation; tracks borrowing-cost tax amortization in **Tax** | 
| **Stock** *(Established Router)* | `KGM`, `KPL` | Sarah Vance, David Chen, Liam O'Connor, Elena Rostova (RO) | Lithium cells, steel enclosures, and finished modular BESS units across Newcastle (`FIFO`) and Singapore (`Weighted Average`); inter-warehouse transfers; landed-cost freight; quarterly stocktake shrinkage | Multi-warehouse item master, `FIFO` and `Weighted Average` cost-layer valuation, goods-receipt (`GRNI`), stock transfer orders, cycle-count shrinkage adjustments, and `INV-01` Ownership = Location quantity balance | Receives PO deliveries from **Payables**; dispatches components to **Projects** and finished goods to customer orders; eliminates Unrealized Profit in Closing Inventory (`UPIS`) on `KGM` $\rightarrow$ `KPL` sales | 
| **Payroll** *(Established Router)* | `KGM`, `KIP`, `KHL` | Sarah Vance, David Chen, Hannah Abbott, Elena Rostova (RO) | 82 Australian employees (plus 14 off-STP Singapore staff): Manufacturing Award shift technicians at `KGM`, salaried engineers at `KIP`, executive staff at `KHL`, plus one termination payout and one reversed/re-run pay cycle | Fortnightly pay-run calculation, award overtime/allowances, `PAYG` withholding, Superannuation Guarantee (`SG` 12%) + salary-sacrifice super, annual/long-service leave provisions, and `STP` payload generation | Allocates engineer labour hours directly into **Projects** WIP/Capex; remits `PAYG` and super liabilities through **Payables**/**Treasury**; feeds multi-state NSW/QLD payroll tax grouping in **Tax** | 
| **Treasury** *(Newer Router)* | `KHL`, `KPL` | Sarah Vance, David Chen, Priya Nair, `svc-bank-feed` (ingest), Elena Rostova (RO) | Multi-currency bank accounts (`AUD`, `USD`, `SGD`), opening bank cutover (`1 Jul 2024` unpresented EFTs/deposits in transit), automated bank-feed matching, `KHL` cash sweeps, `USD/AUD` FX forwards, and tiered payment approvals | Multi-currency cashbook, automated bank-feed reconciliation, FX spot/forward settlement, intercompany cash sweeping, and server-enforced payment governance (`< $25k` single approver vs. `>= $25k` dual executive sign-off) | Settles **Payables** supplier batches, **Payroll** net pay/super, **Loan** repayments, **Lease** rent, and **Investments** trade/coupon cash; posts `AASB 121` unrealized/realized FX revaluations | 
| **Payables** *(Newer Router)* | `KGM`, `KIP`, `KHL`, `KPL` | Sarah Vance, David Chen, Liam O'Connor, Elena Rostova (RO) | Domestic steel/component bills (`AUD`), imported battery cell bills (`USD`/`EUR`), 3-way PO-Receipt-Invoice matching, subcontractor progress claims with 5% retention, disputed vendor credit note, landlord rent overbilling exception, and engineer expense reimbursements | Vendor master, 3-way matching tolerances, multi-currency AP sub-ledger, retention holdbacks, credit-note netting, rejected-batch workflow, and maker-checker payment batch submission | Capitalizes inventory receipts into **Stock** and capex bills into **Assets**/**Projects**; verifies rent/non-lease maintenance against **Lease**; routes approved payment batches to **Treasury**; tags `G10`/`G11`/`GST-free`/`RITC` codes for **Tax** | 
| **Tax** *(Newer Router)* | `KHL` (Head Entity), All | Sarah Vance, David Chen, Priya Nair, Elena Rostova (RO) | Consolidated Australian tax group (`KHL`, `KGM`, `KIP`): quarterly `BAS`, monthly `PAYG` installments, `Div 230 TOFA` fair-value election, `CGT` lot relief, `Div 775` FX events, `FBT` on `KIP` fleet, NSW/QLD payroll tax grouping, and `KGM` R&D tax offset | `BAS` aggregation (`G1`, `1A`, `1B`, `G10`, `G11`, `W1`, `W2`), `ITAA 1997` parallel tax-basis ledger, franking account & `FITO` register, `RITC` apportionment on financial supplies, and automated `DTA`/`DTL` workpapers (`INV-06`) | Consumes dual-basis ledger events from **Assets**, **Lease**, **Loan**, **Payroll**, **Payables**, and **Investments** to generate automated Book-to-Tax reconciliations | 
| **Assets** *(Newer Router)* | `KGM`, `KIP`, `KHL` | Sarah Vance, David Chen, Liam O'Connor, Elena Rostova (RO) | CNC laser cutter (`$1.4M`, diminishing value), commercial ute fleet (`$420k`, prime cost), mid-year vehicle disposal with gain/loss, capitalization of `KGM`'s completed internal R&D test-rig project, and auto-synced RoU leased assets | Fixed asset register, dual depreciation engines (`AASB` accounting useful life vs. `ITAA 1997` effective life), additions, project-WIP capitalization, RoU asset sync, revaluations, and disposal gain/loss journals | Receives completed capex transfers from **Projects**, RoU lifecycle events from **Lease**, and direct equipment bills from **Payables**; feeds `DTA`/`DTL` temporary differences into **Tax** | 
| **Projects** *(Newer Router)* | `KIP`, `KGM` | Sarah Vance, David Chen, Marcus Silva, Elena Rostova (RO) | **External EPC:** *Hunter Valley Grid BESS* (`$6.8M` fixed-price milestone contract with over/under-billing WIP). **Internal Capex:** *Automated Cell Line Upgrade* at `KGM` (labour + materials capitalized to **Assets**) | Project WBS, budget vs. actual cost tracking, timesheet labour absorption, material issues, `AASB 15` percentage-of-completion revenue recognition, milestone progress billing, and capex project close-out | Absorbs engineer hours from **Payroll**, components from **Stock**, and subcontractor bills from **Payables**; issues milestone invoices to Receivables and capitalizes capex to **Assets** | 
| **Investments** *(Newer Router)* | `KHL` | Sarah Vance, David Chen, Priya Nair, `svc-market-data` (feed), Elena Rostova (RO) | ASX 200 dividend equities (unsettled `cum`/`ex` trades, rights issue, franking credits), `ACGB` bonds (purchased accrued interest, `EIR`), `US Treasury` bonds (`FWT` + `DTA` reclaim), callable corporate FRNs, `AONIA` IRS, and 25% associate `SSS` (`AASB 128`) | Ownership = Location position sub-ledger (`INV-01`), 3-stage Corporate Actions (`INV-02`), bootstrapped spot/forward curves, `OAS` lattice & `KRD`/`DTS` risk snapshots, `AASB 9`/`13`/`128` + `ITAA 1997` dual journals (`INV-03`), `TWR`/Brinson attribution (`INV-05`), and `GIPS 2020` composites | Settles trade cash, variation margin, and net coupons/dividends into **Treasury**; posts `FWT`/`FITO` and `TOFA`/`CGT` lot realizations to **Tax**; feeds Kimball analytical warehouse | 
| **General Ledger & Consolidation** *(Core Foundation)* | Group (`KHL` + Subs + `SSS`) | Sarah Vance, David Chen, Elena Rostova (RO) | Multi-entity chart of accounts (`AUD` and `SGD`), locked `FY2025`/`FY2026` periods, soft-closed `June 2026`, open `July 2026`, intercompany eliminations, `AASB 121` `OCI` translation reserve, and `INV-01`–`INV-06` control views | Bi-temporal immutable journals, multi-currency functional/presentation translation, intercompany elimination engine (`UPIS`, loans, management fees), period close locks, and statutory financial statements | Central double-entry spine receiving balanced journal batches (`ledger.batch-posted`) from all 10 modules | 
| **Receivables / Order-to-Cash** *(Core Foundation)* | `KGM`, `KIP` | Sarah Vance, David Chen, Marcus Silva (milestones), Elena Rostova (RO) | Commercial battery enclosure sales (`KGM`), utility EPC milestone invoices (`KIP`), partial cash allocations, customer credit notes, dishonoured receipt reversal, and `AASB 9` simplified-matrix `ECL` bad-debt provision | Customer master & credit limits, sales/milestone invoicing, AR ageing buckets, receipt matching, credit-note handling, and `ECL` impairment staging | Triggers finished-goods dispatch in **Stock**, clears project contract assets/unearned revenue in **Projects**, and reconciles cash receipts in **Treasury** | 

### 2.2 Cross-Module Integration Chains

1. **Capex Build-to-Operate (`Payroll` + `Stock` + `Payables` $\rightarrow$ `Projects` $\rightarrow$ `Assets` $\rightarrow$ `Tax`):** `KGM` engineers log timesheets, draw parts from Newcastle stock, and receive tooling bills against the *Automated Cell Line Upgrade* project; completion capitalizes into **Assets**, triggering dual `AASB`/`ITAA` depreciation and R&D tax offset adjustments.

2. **Procure-to-Pay & FX Hedging (`Stock` + `Payables` $\rightarrow$ `Treasury` $\rightarrow$ `Tax`):** `KGM` imports `USD` lithium cells, hedges via `USD/AUD` FX forward, revalues open payables under `AASB 121`, settles under server-enforced dual sign-off (`>= $25k`), and records `Div 775` FX realization gains/losses.

3. **Contract-to-Cash (`Payroll` + `Stock` + `Payables` $\rightarrow$ `Projects` $\rightarrow$ `Receivables` $\rightarrow$ `Treasury`):** `KIP` recognizes `AASB 15` percentage-of-completion revenue on *Hunter Valley Grid BESS*, holds back 5% subcontractor retention, raises milestone invoices, and matches utility EFT receipts.

4. **Corporate Liquidity & Yield-Curve (`Treasury` + `Loan` + `Investments` $\rightarrow$ `GL` $\rightarrow$ `Tax`):** `KHL` sweeps surplus cash, manages its `$15M` `BBSW` loan alongside an `AONIA` IRS and bond/equity portfolio, and runs a `+100 bps` curve shock updating `OAS`/`KRD`/`DTS`, `AASB 9` hedge effectiveness, `TOFA` accruals, and `TWR`/Brinson attribution.

5. **Corporate Actions & Cross-Border Tax (`Investments` $\rightarrow$ `Treasury` + `Tax` + `GL`):** An ASX dividend (with unsettled `cum-dividend` trade) and `US Treasury` coupon run the 3-stage Corporate Actions engine (Ex $\rightarrow$ Record + claims + fractions $\rightarrow$ Payment), sweeping net cash to **Treasury** and franking/`FWT`/`FITO`/`DTA` reclaims to **Tax**.

6. **Group Consolidation & Period Close (`All Modules` $\rightarrow$ `GL` $\rightarrow$ `Tax`):** `KPL` (`SGD`) translates to `AUD` (`OCI`), intercompany loans, management fees, and `UPIS` eliminate automatically, `INV-01`–`INV-06` pass, and periods lock.

### 2.3 Kestrel Lease Portfolio & `ERP.Leasing` Showcase Scenarios

To exercise every capability in `devdocs/plans/erp_leasing_remediation_plan.md`—including full AASB 16 initial RoU valuation, mid-term modifications, subleases, foreign-currency remeasurement, equipment/purchase options, and operational/reporting tools—Kestrel seeds **seven lease contracts** across all four operating entities, backed by a governed multi-currency `ibr_rate_curve`.

#### A. Complete 7-Contract Lease Portfolio (`leases.json`)

| Contract & Entity | Asset Class | Key Terms to Seed | `ERP.Leasing` Capabilities Exercised | 
| ----- | ----- | ----- | ----- | 
| **Newcastle Factory Warehouse (`KGM`)** *(Baseline)* | Property | 7-year lease (`$38,000/mo`), 3.5% annual escalation, `$120,000` make-good provision | Core `AASB 16` RoU capitalization, restoration provision, long-term (`> 5 yrs`) maturity bucket | 
| **Sydney Office Multifunction Printer (`KHL`)** *(Baseline)* | IT / Office Hardware | 12-month low-value lease (`$320/mo`) | `LEWVALEASE` / `SHORTLEASE` exemption bypassing capitalization to straight-line expense | 
| **Sydney CBD Head Office (`KHL`)** *(New)* | Property | 5-year lease (`$22,000/mo`), **3-month rent-free incentive**, `$18,000` legal/broker **Initial Direct Costs**, `$44,000` prepaid rent, annual **Sydney CPI** escalation | Complete Initial RoU formula (IDC + prepayments − incentives); **Mass CPI Remeasurement Utility**; `Assets` auto-provisioning | 
| **Newcastle Warehouse Bay B Sublease (`KGM`)** *(New)* | Sublease (Lessor) | `KGM` sublets 20% of unused Newcastle warehouse floor area to a local logistics partner for 3 years (`$8,500/mo`) | **Sublease & Lessor Accounting** (parent-child contract link, 20% RoU derecognition, Net Investment in Sublease receivable, sublease income disclosure) | 
| **Tuas Bonded Warehouse (`KPL` — Singapore)** *(New)* | Property (FX) | 4-year lease denominated in `SGD` (`S$14,500/mo`), with an optional 2-year renewal window | **Foreign-Currency Lease Remeasurement (`AASB 121`)** (period-end spot revaluation of liability to P&L vs. historical-rate RoU); multi-currency **IBR Rate Curve** | 
| **Heavy Forklift & Overhead Crane Bundle (`KGM`)** *(New)* | Plant & Equipment | 4-year lease (`$6,200/mo` base rent + `$1,100/mo` **non-lease maintenance**), plus a **$35,000 bargain purchase option** reasonably certain to be exercised | **Equipment leasing**, **Lease vs. Non-Lease component split** (maintenance expensed in `Payables`), and depreciation over asset useful life rather than lease term | 
| **Brisbane Site Office & Commercial Ute Fleet (`KIP`)** *(New)* | Vehicles / Modular | 3-year lease on 2 modular site offices (`$3,400/mo`) and a 3-year fleet lease on 3 field utes (`$3,900/mo`, non-exempt despite per-unit cost) | **Lease Classification & Exemption Wizard** (blocking vehicles from low-value exemption); `Assets` / `Tax` (`FBT`) linkage; mid-term **early termination / fleet swap** | 

#### B. Reference IBR Curve & Bulk Migration Fixtures

* **`ibr-curves.json` (`leasing.ibr_rate_curve`):** Seeds date-effective Incremental Borrowing Rates for `AUD` (`KHL`, `KGM`, `KIP`) and `SGD` (`KPL`) across `1Y`, `3Y`, `5Y`, and `7Y` tenors (`1 Jul 2024`, `1 Jul 2025`, `1 Jan 2026`, `1 Jul 2026`), eliminating hardcoded discount rates and providing audit evidence for modification remeasurements.

* **`legacy_leases_import.csv`:** Sample validated CSV upload representing `KGM`'s `1 July 2024` cutover leases to demonstrate the **Bulk Contract Migration / Import Tool**.

#### C. Operational Events, Reporting & Tooling Test Scenarios

1. **Mid-Term Modification & Early Termination (`FY2026 Q2`):** `KIP` terminates one leased field ute 14 months early after upgrading to a heavier service vehicle, and `KGM` exercises a 2-year extension option on its crane lease using a revised `IBR` from `ibr_rate_curve`. Verifies derecognition gain/loss journals, prospective RoU/liability schedule recalculation, maker-checker approval, and the **Modification Audit Trail**.

2. **Quarterly Mass CPI Remeasurement (`FY2026 Q3`):** Following an ABS quarterly CPI release, David Chen runs the **Mass CPI Remeasurement Utility** across `KHL`'s Sydney office and `KGM`'s Newcastle warehouse in a single batch preview before committing adjustment journals.

3. **Month-End Batch Close & Statutory Audit Pack (`Jun 2026` Close):** David Chen runs the **Batch Period-End Runner** (monthly interest/depreciation + **Current vs. Non-Current liability reclassification** + `KPL` `AASB 121` FX remeasurement). Elena Rostova (External Auditor) pulls the **AASB 16 Disclosure Pack** (Undiscounted Maturity Analysis `< 1 yr` / `1–5 yrs` / `> 5 yrs`, RoU/Liability Roll-Forwards, Weighted-Average Term & IBR, Sub-Ledger-to-GL tie-out, and Book-to-Tax `DTA`/`DTL` workpaper).

4. **Invoice vs. Contract Verification Exception (`Jul 2026` — Active Queue):** Incoming `Payables` landlord bill for `KHL`'s Sydney office overbills the CPI escalation by 1.5% and bundles `$2,400` of unapproved building outgoings, triggering the **Invoice vs. Contract Verification Tool** prior to payment batching.

5. **What-If Covenant Simulation (`Jul 2026` — Active Queue):** Sarah Vance (Group CFO) runs the **What-If Scenario Simulator** to model a proposed 5-year `$1.8M` Melbourne distribution warehouse lease against `KHL`'s `$15M` syndicated loan debt-to-EBITDA covenant before committing.

6. **Critical-Date Alerts & Document Vault (`Jul 2026` — Active Queue):** The **Critical-Date Alerting Engine** surfaces two live warnings—`KPL`'s Singapore renewal-option notice cutoff (60 days out) and `KGM`'s annual rent review (30 days out)—with synthetic signed lease deeds, CPI notices, and make-good quotes stored in the **Contract Document Vault**.

## 3. Personas, Service Principals & RBAC / SoD Access Matrix

| Identity | Type | `Lease` | `Loan` | `Stock` | `Payroll` | `Treasury` | `Payables` | `Tax` | `Assets` | `Projects` | `Investments` | Maker / Checker & Governance Rule | 
| ----- | ----- | ----- | ----- | ----- | ----- | ----- | ----- | ----- | ----- | ----- | ----- | ----- | 
| **Sarah Vance** *(Group CFO)* | Human | R/W | R/W | R/W | R/W | R/W | R/W | R/W | R/W | R/W | R/W | Executive Approver (`>= $25k` Treasury wires, period close); cannot self-approve own entries | 
| **David Chen** *(Controller)* | Human | R/W | R/W | R/W | R/W | R/W | R/W | R/W | R/W | R/W | R/W | Accounting/Tax/Payroll/Lease Approver; blocked from self-approving own journal batches | 
| **Priya Nair** *(Treasury & Inv. Mgr)* | Human | — | R/W | — | — | R/W | — | R/W | — | — | R/W | Maker on **Investments**; Tier-1 Approver (`< $25k`) on **Treasury**; `403` on all other 6 routers | 
| **Liam O'Connor** *(AP & Inventory Lead)* | Human | — | — | R/W | — | — | R/W | — | R/W | — | — | Maker on **Payables**, **Stock**, **Assets**; cannot approve own AP batches; `403` on other 7 routers | 
| **Hannah Abbott** *(Payroll Lead)* | Human | — | — | — | R/W | — | — | — | — | — | — | Maker on **Payroll** pay runs & `STP`; requires Controller approval to post; `403` on other 9 routers | 
| **Marcus Silva** *(Senior PM)* | Human | — | — | — | — | — | — | — | — | R/W | — | Maker on **Projects** timesheets & milestone claims; `403` on **Payroll** rates, **Payables**, and other routers | 
| **Elena Rostova** *(External Auditor)* | Human | RO | RO | RO | RO | RO | RO | RO | RO | RO | RO | Read-only across all 10 routers + audit logs & `INV-01`–`INV-06` views; `403` on all writes | 
| **`svc-bank-feed`** | Service | — | — | — | — | Ingest | — | — | — | — | — | Machine token scoped strictly to `POST /treasury/bank-feeds` | 
| **`svc-stp-gateway`** | Service | — | — | — | Receipt | — | — | — | — | — | — | Machine token scoped strictly to `POST /payroll/stp-receipts` | 
| **`svc-market-data`** | Service | — | — | — | — | — | — | — | — | — | Ingest | Machine token scoped strictly to `POST /investments/market-snapshots` | 

*(Legend: `R/W` = Read/Write via `requireAppAccess`, `RO` = Read-Only, `—` = Denied with `403 Forbidden`.)*

## 4. 24-Month Deterministic Story Arc & Seed Timeline

1. **Opening Cutover (`1 July 2024`):** Audited opening trial balances across `KHL`, `KGM`, `KIP`, and `KPL`, opening bank cutover (unpresented EFTs and deposits in transit), initial warehouse stock lots, existing machinery, syndicated loan drawdown, opening corporate treasury holdings, and initial `ibr_rate_curve` / `legacy_leases_import.csv` onboarding.

2. **Closed `FY2025` (`Jul 2024 – Jun 2025` — Locked):** Full monthly cycles—fortnightly payrolls, supplier bills, manufacturing builds, fixed-income coupons, quarterly `BAS` lodgments, routine lease schedules, monthly overhead/management-fee allocations, and locked `FY2025` year-end close.

3. **Closed `FY2026` (`Jul 2025 – Jun 2026` — Soft-Closed Jun 2026):**

   * **Q1 (`Aug 2025`):** `KGM` signs the 7-year Newcastle warehouse lease (`AASB 16`) and activates the Bay B sublease; `KHL` commences its Sydney CBD HQ lease (IDC + rent-free incentive); `KIP` wins *Hunter Valley Grid BESS*.

   * **Q2 (`Nov 2025`):** `KHL` acquires 25% of `SSS` (`AASB 128`); `KGM` capitalizes its completed internal R&D test-rig project into **Assets** and extends its crane lease; `KIP` executes a mid-term early termination on one leased field ute.

   * **Q3 (`Feb 2026`):** Mandatory ASX cash dividend + multi-stage Rights Issue with an unsettled `cum-dividend` trade, plus a `US Treasury` coupon with 15% treaty `FWT` and reclaim receivable; David Chen runs the **Mass CPI Remeasurement Utility** across `KHL` and `KGM` property leases.

   * **Q4 (`May–Jun 2026`):** Parallel `+100 bps` yield-curve shift testing bond `MTM`, swap hedge effectiveness, `OAS` lattice repricing, and full `FY2026` statutory + `ITAA 1997` tax close (including `UPIS` elimination, **Batch Period-End Lease Runner**, Current/Non-Current reclassification, `KPL` `AASB 121` FX lease revaluation, and **AASB 16 Disclosure Pack**).

4. **Live Operational Window (`1 Jul – 15 Jul 2026` — Open):**

   * 3 **Payables** supplier batches awaiting **Treasury** approval (two `< $25k`, one `$64,500` wire requiring dual sign-off), plus 1 **Sydney Office landlord bill** flagged by the **Invoice vs. Contract Verification Tool** (1.5% CPI overbill + `$2,400` unapproved outgoings).

   * 1 voluntary **Corporate Action** election (DRIP vs. Cash) open ahead of its internal cutoff deadline.

   * 1 intentional **Nostro cash break** (`$1,250` unallocated bank fee) and 1 **Custodian depot variance** in the reconciliation triage queue.

   * 2 live **Critical-Date Lease Alerts** (`KPL` Singapore renewal-option cutoff at 60 days; `KGM` annual rent review at 30 days) and a saved **What-If Scenario Simulation** modeling a proposed `$1.8M` Melbourne warehouse lease against `KHL` loan covenants.

   * Historical negative/exception audit trail: 1 rejected AP batch, 1 voided vendor bill, 1 reversed/re-run pay run, 1 cancelled investment trade, and 1 dishonoured customer receipt.

## 5. Reproducible Seeding Architecture (`packages/seed-kestrel`)

```
packages/seed-kestrel/
├── fixtures/
│   ├── entities.json
│   ├── organisational-units.json
│   ├── cost-centers.json          # 15 Cost Centers, 5 Profit Centers & overhead allocation rules
│   ├── employees.json             # 96-employee master roster (Appendix A)
│   ├── personas-rbac.json         # 7 human personas + 3 service principals
│   ├── chart-of-accounts.json     # GL accounts with mandatory cost/profit center dimension flags
│   ├── instruments.json
│   ├── leases.json                # 7-contract portfolio (property, equipment, fleet, sublease, FX)
│   ├── ibr-curves.json            # Date-effective AUD & SGD IBR curves (1Y/3Y/5Y/7Y)
│   ├── legacy_leases_import.csv   # Bulk contract migration / cutover test file
│   └── scenarios/
│       ├── fy2025-baseline.json
│       ├── fy2026-events.json
│       └── fy2027-open-queue.json
├── src/
│   ├── seed-runner.ts             # Routes all events through domain services
│   ├── prng.ts                    # Deterministic mulberry32 market/tick generator
│   └── verify-invariants.ts       # Automated INV-01..INV-06 + RBAC negative tests
└── golden-reports/                # Expected Consolidated P&L, BS, BAS, AASB 16 & GIPS tear sheets
```

## Appendix A: Full 96-Employee Master Roster (As at July 2026)

*All Australian salaries are quoted as **base salary excluding 12% Superannuation Guarantee** (effective FY2026–27). Singapore salaries are quoted in **SGD excluding employer CPF** (where applicable). Street addresses are synthetic.*

### A.1 Kestrel Holdings Ltd (`KHL` — 14 Staff, Sydney NSW)

#### `KHL-110` — Executive & Corporate (3)

| ID | Name & Age | Role | Base Salary & Bonus | Education | Address (Sydney, NSW) | Start Date, Backstory & Career Progression | 
| ----- | ----- | ----- | ----- | ----- | ----- | ----- | 
| `KHL-001` | **Alistair McAllister** (56) | Chief Executive Officer | $340,000 AUD + up to 25% STI + LTI equity | BE (Electrical), UNSW; MBA, AGSM | 14 Harbourview Cres, Mosman NSW 2088 | **Started:** Jul 2016 (Co-Founder). Former GM at a Hunter Valley switchgear firm; founded KGM in 2016, spun up KIP in 2019, and restructured into KHL in 2022 to lead the group's BESS transition. | 
| `KHL-002` | **Sarah Vance** (47) | **Group CFO** | $265,000 AUD + 20% STI | BCom (Accounting & Finance), USYD; CA | 88 Raglan St, Neutral Bay NSW 2089 | **Started:** Mar 2022. Spent 12 years at a Big 4 firm and 6 years as CFO of an ASX-listed engineering group. Hired to establish KHL's syndicated debt facility, treasury governance, and investment portfolio. | 
| `KHL-003` | **Amira Al-Mansoor** (43) | Company Secretary & Legal Counsel | $210,000 AUD + 12% STI | LLB / BA, UTS; FGIA | 22/140 Pacific Hwy, Greenwich NSW 2065 | **Started:** Aug 2022. Infrastructure and banking lawyer previously at a top-tier Sydney firm. Negotiates KHL's ISDA/CSA/GMRA agreements, EPC head contracts, and board governance. | 

#### `KHL-120` — Group Finance & Tax (5)

| ID | Name & Age | Role | Base Salary & Bonus | Education | Address (Sydney, NSW) | Start Date, Backstory & Career Progression | 
| ----- | ----- | ----- | ----- | ----- | ----- | ----- | 
| `KHL-004` | **David Chen** (41) | **Financial Controller** | $195,000 AUD + 15% STI | BCom (Accounting), UNSW; CPA | 51 Epping Rd, Lane Cove NSW 2066 | **Started:** May 2022. Rose from Senior Manager in audit to Group Reporting Manager in energy retail. Joined KHL to build the multi-entity AASB consolidation and month-end close controls. | 
| `KHL-005` | **Fiona Gallagher** (39) | Group Tax Manager | $175,000 AUD + 10% STI | BBus (Accounting), UTS; MTax, USYD; CTA | 9 Balmoral Ave, Croydon Park NSW 2133 | **Started:** Oct 2022. Ex-ATO and corporate tax advisory specialist. Manages KHL's tax consolidated group, Div 230 TOFA elections, CGT lot relief, FBT, and NSW/QLD payroll tax grouping. | 
| `KHL-006` | **Toby Keneally** (33) | Senior Financial Accountant | $132,000 AUD + 8% STI | BCom, Macquarie University; CA | 17/45 Glebe Point Rd, Glebe NSW 2037 | **Started:** Feb 2023. Started in mid-tier audit before moving to commercial accounting. Promoted from Financial Accountant in Jul 2024; owns AASB 16 leases, AASB 128 associate entries, and GL reconciliations. | 
| `KHL-007` | **Mei-Ling Zhou** (31) | Senior Financial Accountant | $128,000 AUD + 8% STI | MProfAcc, USYD; CPA | 304/12 Help St, Chatswood NSW 2067 | **Started:** Sep 2023. Bilingual Mandarin/English accountant with prior experience in cross-border manufacturing. Handles KPL Singapore AASB 121 translations and intercompany UPIS eliminations. | 
| `KHL-008` | **Caleb Osei** (27) | Financial Analyst | $105,000 AUD + 6% STI | BEc (Finance & Econometrics), UNSW | 8/92 Marrickville Rd, Marrickville NSW 2204 | **Started:** Jan 2024. Graduate analyst from an infrastructure fund who joined KHL to own group budgeting, 13-week cash-flow forecasting, and Kimball BI warehouse reporting. | 

#### `KHL-130` — Treasury & Investments (3)

| ID | Name & Age | Role | Base Salary & Bonus | Education | Address (Sydney, NSW) | Start Date, Backstory & Career Progression | 
| ----- | ----- | ----- | ----- | ----- | ----- | ----- | 
| `KHL-009` | **Priya Nair** (38) | **Treasury & Investments Manager** | $185,000 AUD + 15% STI | BCom (Finance), Melbourne; CFA | 44 Willoughby Rd, Crows Nest NSW 2065 | **Started:** Jun 2022. Former corporate treasury dealer at a major Australian bank. Manages KHL's $15M BBSW loan, USD/AUD FX forwards, and surplus-cash fixed income/ASX portfolio. | 
| `KHL-010` | **Lachlan Byrne** (29) | Treasury Dealer | $118,000 AUD + 8% STI | BFin, ANU; AFMA Accredited | 6/210 Clovelly Rd, Randwick NSW 2031 | **Started:** Nov 2023. Previously a money-market operations analyst. Executes daily intercompany cash sweeps, spot FX conversions, and bank-feed exception triage. | 
| `KHL-011` | **Sora Takahashi** (34) | Middle-Office Risk & Performance Analyst | $138,000 AUD + 10% STI | MQuantFin, UTS; FRM | 112/88 Christie St, St Leonards NSW 2065 | **Started:** Apr 2024. Quantitative analyst from a boutique fixed-income manager. Independently runs OAS/KRD/DTS risk checks, L1/L2/L3 valuation governance, and TWR/Brinson attribution. | 

#### `KHL-140` — People, IT & Admin (3)

| ID | Name & Age | Role | Base Salary & Bonus | Education | Address (Sydney, NSW) | Start Date, Backstory & Career Progression | 
| ----- | ----- | ----- | ----- | ----- | ----- | ----- | 
| `KHL-012` | **Hannah Abbott** (36) | **People & Payroll Lead** | $125,000 AUD + 8% STI | BBus (HR), WSU; Dip. Payroll Services | 33 Station St, West Ryde NSW 2114 | **Started:** Jul 2021 (transferred from KGM to KHL in 2022). Award-interpretation specialist who modernized Kestrel's fortnightly payrolls, STP Phase 2 reporting, and leave-accrual controls. | 
| `KHL-013` | **Rohan Deshmukh** (35) | ERP / IT Systems Administrator | $135,000 AUD + 8% STI | BSc (Computer Science), UNSW | 19/60 Macquarie St, Parramatta NSW 2150 | **Started:** Jan 2023. Former systems admin for a logistics group. Oversees Entry's RBAC (`requireAppAccess` grants), service-principal API tokens, and bank/market-data feed integrations. | 
| `KHL-014` | **Chloe Papadopoulos** (28) | Executive Assistant & Office Coordinator | $88,000 AUD + 5% STI | Dip. Business Administration, TAFE NSW | 15/74 Coogee Bay Rd, Coogee NSW 2034 | **Started:** Aug 2023. Supports the CEO and CFO, coordinates Sydney CBD office operations, manages travel bookings, and administers low-value office equipment leases. | 

### A.2 Kestrel Grid Manufacturing Pty Ltd (`KGM` — 42 Staff, Newcastle NSW)

#### `KGM-210` — Plant Management & Engineering (6)

| ID | Name & Age | Role | Base Salary & Bonus | Education | Address (Newcastle / Hunter, NSW) | Start Date, Backstory & Career Progression | 
| ----- | ----- | ----- | ----- | ----- | ----- | ----- | 
| `KGM-001` | **Gavin Trewhella** (52) | Plant Manager | $175,000 AUD + 12% STI | BE (Mechanical), University of Newcastle | 24 Scenic Dr, Merewether NSW 2291 | **Started:** Jul 2016 (Founding Employee #2). Led the original switchgear workshop from 6 staff to 42; oversees factory P&L, safety, and the Automated Cell Line Upgrade capex project. | 
| `KGM-002` | **Nadia Kowalski** (37) | Senior Manufacturing Engineer | $130,000 AUD + 8% STI | BE (Mechatronics), University of Newcastle | 112 Darby St, Cooks Hill NSW 2300 | **Started:** Mar 2019. Joined from automotive component manufacturing; promoted to Senior in 2023. Leads enclosure thermal design and logs R&D hours to internal capex projects. | 
| `KGM-003` | **Kieran Patel** (31) | Manufacturing Engineer | $108,000 AUD + 6% STI | BE (Electrical), University of Newcastle | 45 Lake Rd, Elermore Vale NSW 2287 | **Started:** Feb 2021. Graduate engineer who developed KGM's automated busbar CNC nesting workflows; actively contributes to the R&D test-rig build. | 
| `KGM-004` | **Breeanna Sutton** (28) | Manufacturing Engineer | $102,000 AUD + 6% STI | BE (Industrial & Mechanical), UON | 8/19 Beaumont St, Hamilton NSW 2303 | **Started:** Jul 2023. Previously a process engineer in mining equipment; focuses on lean cell-assembly line balancing and quality yield improvements. | 
| `KGM-005` | **Darren "Dazza" Hewitt** (48) | Maintenance Electrician | $104,000 AUD + overtime/call-out | Cert III Electrotechnology; NSW Electrical Licence | 78 Main Rd, Cardiff NSW 2285 | **Started:** Oct 2017. Ex-Hunter coal-washery sparky. Maintains the $1.4M CNC laser cutter, overhead cranes, and factory HV test bay. | 
| `KGM-006` | **Sione Vailea** (35) | Maintenance Electrician | $98,000 AUD + overtime/call-out | Cert III Electrotechnology; Cert IV Instrumentation | 14 Pacific Hwy, Charlestown NSW 2290 | **Started:** May 2021. Specializes in PLC diagnostics and preventative maintenance scheduling; joined KGM after 8 years in food-processing plants. | 

#### `KGM-220` — Production & Assembly — Award Shift Workers (26)

*All 26 roles are covered under the Manufacturing and Associated Industries and Occupations Award, receiving 15% afternoon-shift loadings where rostered, overtime penalties, and tool/meal allowances.*

| ID | Name & Age | Role | Base Salary & Bonus/Allowances | Education / Trade | Address (Newcastle / Hunter, NSW) | Start Date, Backstory & Career Progression | 
| ----- | ----- | ----- | ----- | ----- | ----- | ----- | 
| `KGM-007` | **Wayne Pritchard** (51) | Leading Hand — Battery Assembly | $96,000 AUD + shift/OT | Cert III Electrotechnology | 32 Glebe Rd, The Junction NSW 2291 | **Started:** Aug 2016. Longest-serving shop-floor technician; promoted to Leading Hand (Day Shift) in 2020. Mentors all electrical apprentices. | 
| `KGM-008` | **Maree Sullivan** (44) | Leading Hand — Battery Assembly | $95,000 AUD + shift/OT | Cert III Engineering (Electrical) | 61 Brunker Rd, Adamstown NSW 2289 | **Started:** Feb 2018. Runs the Afternoon Shift assembly line; known for zero-defect HV switchgear wiring audits. | 
| `KGM-009` | **Tariq Haddad** (33) | Electrical / Battery Assembly Tech | $86,000 AUD + shift/OT | Cert III Electrotechnology | 19 Maitland Rd, Mayfield NSW 2304 | **Started:** Jun 2019. Migrated from Lebanon with electrical trade experience; completed Australian trade recognition at TAFE Newcastle. | 
| `KGM-010` | **Jodie-Lee Campbell** (29) | Electrical / Battery Assembly Tech | $84,000 AUD + shift/OT | Cert III Electrotechnology | 40 King St, Warners Bay NSW 2282 | **Started:** Jan 2020. Completed her apprenticeship at KGM (2020–2023) and transitioned to a permanent Day Shift technician role. | 
| `KGM-011` | **Binh Nguyen** (38) | Electrical / Battery Assembly Tech | $86,000 AUD + shift/OT | Cert III Engineering (Electrical) | 77 Nelson St, Wallsend NSW 2287 | **Started:** Nov 2020. Former solar-inverter assembler; specializes in battery management system (BMS) harness integration. | 
| `KGM-012` | **Callum MacLeod** (26) | Electrical / Battery Assembly Tech | $82,000 AUD + shift/OT | Cert III Electrotechnology | 12/55 Tudor St, Hamilton NSW 2303 | **Started:** Mar 2021. Joined straight after finishing his trade in Maitland; cross-trained on both switchgear and BESS racks. | 
| `KGM-013` | **Anika Sharma** (30) | Electrical / Battery Assembly Tech | $84,000 AUD + shift/OT | Dip. Electrical Engineering, TAFE NSW | 93 Griffiths Rd, Lambton NSW 2299 | **Started:** Sep 2021. Moved from Sydney to Newcastle for lifestyle; leads afternoon-shift BMS firmware flashing. | 
| `KGM-014` | **Jarrod Mundine** (34) | Electrical / Battery Assembly Tech | $86,000 AUD + shift/OT | Cert III Electrotechnology | 28 Hunter St, Raymond Terrace NSW 2324 | **Started:** Feb 2022. Proud Worimi tradesman with background in heavy-vehicle auto-electrics; key member of KGM's safety committee. | 
| `KGM-015` | **Luka Novak** (41) | Electrical / Battery Assembly Tech | $87,000 AUD + shift/OT | Trade Cert (Electrical), Croatia / TRA | 104 Macquarie Rd, Fennell Bay NSW 2283 | **Started:** Jul 2022. Experienced industrial panel builder; handles complex custom utility protection relays. | 
| `KGM-016` | **Tessa Van Der Berg** (27) | Electrical / Battery Assembly Tech | $82,000 AUD + shift/OT | Cert III Electrotechnology | 5/18 Lawson St, Hamilton South NSW 2303 | **Started:** Nov 2022. Former residential sparky who pivoted to industrial renewables for regular shift hours. | 
| `KGM-017` | **Samir Khoury** (36) | Electrical / Battery Assembly Tech | $85,000 AUD + shift/OT | Cert III Engineering (Electrical) | 66 Lake Rd, Wallsend NSW 2287 | **Started:** Apr 2023. Previously built mining control cabinets in Rutherford; brought high-speed wiring techniques to KGM. | 
| `KGM-018` | **Dylan McGrath** (24) | Electrical / Battery Assembly Tech | $80,000 AUD + shift/OT | Cert III Electrotechnology | 15 High St, East Maitland NSW 2323 | **Started:** Aug 2023. Completed his trade at a local contractor; eager afternoon-shift tech targeting a field commissioning role at KIP. | 
| `KGM-019` | **Rina Santos** (32) | Electrical / Battery Assembly Tech | $84,000 AUD + shift/OT | BSc Electrical Tech (Philippines); Cert III | 22/80 Industrial Dr, Mayfield NSW 2304 | **Started:** Jan 2024. Precision electronics assembler; leads low-voltage telemetry and cooling-loop sensor installation. | 
| `KGM-020` | **Beau Henderson** (29) | Electrical / Battery Assembly Tech | $83,000 AUD + shift/OT | Cert III Electrotechnology | 49 Toronto Rd, Booragul NSW 2284 | **Started:** May 2024. Former marine electrician from Lake Macquarie; excels at IP66 weatherproof enclosure sealing. | 
| `KGM-021` | **Grace Okafor** (28) | Electrical / Battery Assembly Tech | $82,000 AUD + shift/OT | Cert III Electrotechnology | 11/44 Glebe Rd, Adamstown NSW 2289 | **Started:** Oct 2024. Career changer from nursing into electrical trades; graduated top of her TAFE Newcastle cohort. | 
| `KGM-022` | **Matteo Conti** (25) | Electrical / Battery Assembly Tech | $80,000 AUD + shift/OT | Cert III Electrotechnology | 31 Beaumont St, Islington NSW 2296 | **Started:** Mar 2025. Recently qualified tradesman hired to support the Hunter Valley Grid BESS manufacturing surge. | 
| `KGM-023` | **Greg "Gazza" Dawson** (54) | Senior CNC Machinist | $94,000 AUD + shift/OT | Cert III Engineering (Mechanical Trade) | 84 Cary St, Toronto NSW 2283 | **Started:** Nov 2016. Master sheet-metal fabricator; commissioned KGM's $1.4M CNC laser cutter and trains junior operators. | 
| `KGM-024` | **Tomasz Zielinski** (42) | CNC Machinist | $89,000 AUD + shift/OT | Cert III Engineering (Fabrication) | 17 Crebert St, Mayfield NSW 2304 | **Started:** Apr 2018. Specialist in 5-axis copper busbar machining and tight-tolerance aluminum heat sinks. | 
| `KGM-025` | **Kylie-Anne Foster** (35) | CNC Machinist | $87,000 AUD + shift/OT | Cert III Engineering (Mechanical) | 52 Pacific Hwy, Belmont NSW 2280 | **Started:** Sep 2020. Runs afternoon-shift CNC turret punch and press-brake operations; zero-scrap record in FY2025. | 
| `KGM-026` | **Hemi Tamati** (39) | CNC Machinist | $88,000 AUD + shift/OT | Cert III Engineering (Fabrication) | 90 Cowper St, Wallsend NSW 2287 | **Started:** Jan 2022. Moved from Auckland with 15 years in heavy steel fabrication; handles structural BESS skid frames. | 
| `KGM-027` | **Arjun Verma** (29) | CNC Machinist | $84,000 AUD + shift/OT | Cert III Engineering (Mechanical) | 4/27 Jesmond Rd, Jesmond NSW 2299 | **Started:** Jul 2023. CAD/CAM programmer and operator; bridged shop-floor machining with KGM's engineering team. | 
| `KGM-028` | **Connor Doyle** (26) | CNC Machinist | $82,000 AUD + shift/OT | Cert III Engineering (Fabrication) | 63 Main Rd, Speers Point NSW 2284 | **Started:** Feb 2024. Qualified fitter/machinist from Cessnock; operates automated laser-cutting cells on afternoon shift. | 
| `KGM-029` | **Helen Georgiou** (46) | Lead QA & Testing Technician | $96,000 AUD + 5% STI | Dip. Electrical Engineering; ISO 9001 Lead Auditor | 29 Memorial Dr, Bar Beach NSW 2300 | **Started:** May 2018. Built KGM's high-voltage dielectric testing protocols and Factory Acceptance Testing (FAT) sign-off gates. | 
| `KGM-030` | **Patrick Ndiaye** (34) | QA & Testing Technician | $88,000 AUD + shift/OT | Adv. Dip. Electrical Engineering, TAFE | 14/62 Union St, Cooks Hill NSW 2300 | **Started:** Oct 2020. Runs thermal-imaging load tests and insulation-resistance verification before WIP moves to finished goods. | 
| `KGM-031` | **Sian Morgan** (31) | QA & Testing Technician | $86,000 AUD + shift/OT | Cert IV Electrical — Instrumentation | 71 Orchardtown Rd, New Lambton NSW 2305 | **Started:** Jun 2022. Former aerospace NDT inspector; handles ultrasonic weld checks and BMS fault-injection testing. | 
| `KGM-032` | **Jacky Wu** (27) | QA & Testing Technician | $84,000 AUD + shift/OT | BEngTech (Electrical), UON | 8/105 Blue Gum Rd, Jesmond NSW 2299 | **Started:** Jan 2024. Automates FAT test-rig data logging and serial-number traceability in Entry's Stock module. | 

#### `KGM-230` — Supply Chain & Warehouse (6)

| ID | Name & Age | Role | Base Salary & Bonus | Education / Licences | Address (Newcastle / Hunter, NSW) | Start Date, Backstory & Career Progression | 
| ----- | ----- | ----- | ----- | ----- | ----- | ----- | 
| `KGM-033` | **Liam O’Connor** (38) | **AP & Inventory Lead** | $112,000 AUD + 8% STI | BBus (Supply Chain), UON | 42 Chatham St, Broadmeadow NSW 2292 | **Started:** Apr 2019. Started as Warehouse Supervisor and took over AP/Inventory in 2022. Owns 3-way PO matching, FIFO stock control, and fixed-asset drafts. | 
| `KGM-034` | **Chantelle Brooks** (32) | Procurement Officer | $86,000 AUD + 5% STI | Dip. Procurement & Contracting | 19 Lake Macquarie Rd, Glendale NSW 2285 | **Started:** Aug 2021. Manages domestic steel/switchgear POs and coordinates USD/EUR lithium cell container arrivals with KPL Singapore. | 
| `KGM-035` | **Ray "Rocky" Borg** (49) | Warehouse & Forklift Operator | $74,000 AUD + OT | LF/LO High-Risk Forklift Licence | 118 Maitland Rd, Hexham NSW 2322 | **Started:** Jan 2017. Veteran storeman who knows every bin in the Newcastle warehouse; manages heavy container devanning. | 
| `KGM-036` | **Tahlia Woods** (26) | Warehouse & Forklift Operator | $70,000 AUD + OT | Cert III Supply Chain Ops; LF Licence | 25/14 King St, Shortland NSW 2307 | **Started:** Mar 2022. Leads daily goods-receipt (`GRNI`) scanning and quarterly FIFO cycle counts. | 
| `KGM-037` | **Farid Ahmadi** (33) | Warehouse & Forklift Operator | $72,000 AUD + OT | LF Forklift Licence; Dangerous Goods Cert | 82 Hanbury St, Mayfield NSW 2304 | **Started:** Nov 2022. Certified in Class 9 dangerous goods handling for lithium-ion battery cell storage and dispatch. | 
| `KGM-038` | **Kyle Jennings** (23) | Warehouse & Forklift Operator | $68,000 AUD + OT | LF Forklift Licence | 47 Pacific Hwy, Swansea NSW 2281 | **Started:** Jul 2024. Picks component kits for assembly lines and dispatches finished BESS units to KIP project sites. | 

#### `KGM-240` — Apprenticeships (4)

*Flagged in Payroll for NSW payroll tax apprentice exemptions.*

| ID | Name & Age | Role | Base Salary & Allowances | Trade Program | Address (Newcastle / Hunter, NSW) | Start Date, Backstory & Career Progression | 
| ----- | ----- | ----- | ----- | ----- | ----- | ----- | 
| `KGM-039` | **Zacari "Zac" Bell** (21) | 4th-Year Electrical Apprentice | $64,000 AUD + tool/OT | Cert III Electrotechnology (TAFE) | 16/30 Beaumont St, Hamilton NSW 2303 | **Started:** Feb 2023. Final-year apprentice due to qualify in early 2027; top performer on switchgear assembly. | 
| `KGM-040` | **Maddison "Maddi" Reid** (20) | 3rd-Year Fabrication Apprentice | $56,000 AUD + tool/OT | Cert III Engineering (Fabrication) | 54 Nelson St, Wallsend NSW 2287 | **Started:** Feb 2024. Joined via a Women-in-Trades school pathway; rotates across CNC laser and welding bays. | 
| `KGM-041` | **Noah Taufa** (19) | 2nd-Year Electrical Apprentice | $49,000 AUD + tool/OT | Cert III Electrotechnology (TAFE) | 89 Cardiff Rd, Elermore Vale NSW 2287 | **Started:** Feb 2025. School-leaver from Lambton High; currently paired with Wayne Pritchard on Day Shift. | 
| `KGM-042` | **Riley Gallagher** (18) | 1st-Year Electrical Apprentice | $42,000 AUD + tool/OT | Cert III Electrotechnology (TAFE) | 12 Lake Rd, Argenton NSW 2284 | **Started:** Feb 2026. Fresh pre-apprenticeship graduate learning low-voltage panel wiring and stock kitting. | 

### A.3 Kestrel Infrastructure Projects Pty Ltd (`KIP` — 26 Staff, Brisbane QLD)

#### `KIP-310` — Project Management & Engineering (14)

| ID | Name & Age | Role | Base Salary & Bonus | Education | Address (Brisbane, QLD) | Start Date, Backstory & Career Progression | 
| ----- | ----- | ----- | ----- | ----- | ----- | ----- | 
| `KIP-001` | **Marcus Silva** (42) | **Senior Project Manager** | $185,000 AUD + 15% STI | BE (Electrical), UQ; PMP | 28 Latrobe Tce, Paddington QLD 4064 | **Started:** Jun 2019 (KIP Launch Lead). Brazilian-Australian engineer with 16 years in utility substations. Leads the $6.8M Hunter Valley Grid BESS contract and approves project timesheets. | 
| `KIP-002` | **Claire McKenzie** (38) | Project Manager | $152,000 AUD + 10% STI | BE (Civil), QUT; MPM | 114 Riding Rd, Hawthorne QLD 4171 | **Started:** Feb 2020. Former transmission-line PM; manages regional QLD solar-farm grid-connection projects. | 
| `KIP-003` | **Devendra Joshi** (36) | Project Manager | $148,000 AUD + 10% STI | BE (Electrical), Griffith; CPEng | 7/450 Logan Rd, Stones Corner QLD 4120 | **Started:** Sep 2021. Promoted from Lead Engineer in Jul 2024; oversees commercial-and-industrial (C&I) battery installations. | 
| `KIP-004` | **Bec Holloway** (34) | Project Manager | $145,000 AUD + 10% STI | BEng (Electrical), QUT | 63 Samford Rd, Alderley QLD 4051 | **Started:** Apr 2023. Joined from a tier-2 EPC contractor; manages multi-site council microgrid rollouts. | 
| `KIP-005` | **Dr. Kwame Mensah** (45) | Principal Grid Engineer | $162,000 AUD + 10% STI | PhD (Power Systems), UQ; RPEQ | 19 Indooroopilly Rd, Taringa QLD 4068 | **Started:** Oct 2019. Registered Professional Engineer of QLD (RPEQ); signs off AEMO GPS (Generator Performance Standards) connection studies. | 
| `KIP-006` | **Yuki Watanabe** (33) | Senior Electrical Engineer | $136,000 AUD + 8% STI | ME (Electrical), UQ; RPEQ | 204/88 Tribune St, South Brisbane QLD 4101 | **Started:** Mar 2021. Specializes in SCADA, inverter-grid synchronization, and protection relay coordination. | 
| `KIP-007` | **Hamish Crawford** (31) | Electrical Engineer | $122,000 AUD + 6% STI | BE (Electrical), QUT | 41 Waterworks Rd, Ashgrove QLD 4060 | **Started:** Aug 2021. Designs HV earthing grids and substation secondary systems; frequent site travel (expense claims). | 
| `KIP-008` | **Zainab Al-Khatib** (29) | Electrical Engineer | $116,000 AUD + 6% STI | BE (Electrical & Renewables), UQ | 15/72 Sandgate Rd, Albion QLD 4010 | **Started:** Jan 2022. Joined as a junior engineer; promoted in 2024. Leads BESS site-layout CAD and cable scheduling. | 
| `KIP-009` | **Mitchell "Mitch" Barnes** (30) | Electrical Engineer | $118,000 AUD + 6% STI | BE (Mechatronics), Griffith | 92 Wynnum Rd, Norman Park QLD 4170 | **Started:** Nov 2022. Focuses on containerised battery HVAC integration and fire-suppression interlocks. | 
| `KIP-010` | **Priyanka Reddy** (27) | Electrical Engineer | $106,000 AUD + 5% STI | BE (Electrical), UQ | 308/150 Bowen Tce, New Farm QLD 4005 | **Started:** Feb 2023. Power-systems modelling specialist running DigSILENT grid simulations for utility bids. | 
| `KIP-011` | **Liam Tui** (26) | Electrical Engineer | $102,000 AUD + 5% STI | BE (Electrical), QUT | 55 Gympie Rd, Kedron QLD 4031 | **Started:** Jan 2024. Graduate engineer rotating between Brisbane design office and Hunter Valley site supervision. | 
| `KIP-012` | **Sophie Lindqvist** (25) | Graduate Electrical Engineer | $92,000 AUD + 5% STI | BE (Hons) Electrical, UQ | 12/240 Vulture St, West End QLD 4101 | **Started:** Feb 2025. Swedish-Australian graduate; supports commissioning checklists and as-built documentation. | 
| `KIP-013` | **Trevor Ngo** (37) | Senior Project Controls Engineer | $134,000 AUD + 8% STI | BCom / BE, QUT | 81 Mains Rd, Sunnybank QLD 4109 | **Started:** Jul 2020. Owns Primavera P6 schedules, AASB 15 percentage-of-completion WIP tracking, and cost-to-complete forecasts. | 
| `KIP-014` | **Emma-Jayne Ross** (30) | Project Controls / Cost Engineer | $110,000 AUD + 6% STI | BBus (Accounting), Griffith | 14/36 Racecourse Rd, Hamilton QLD 4007 | **Started:** May 2023. Reconciles weekly engineer timesheets and subcontractor claims against WBS budgets. | 

#### `KIP-320` — Field Commissioning & Fleet (8)

*The 6 Field Commissioning Technicians are assigned commercial utes from KIP's $420k fleet (driving Assets and FBT calculations in Tax). The 2 QLD apprentices qualify for Queensland's 50% apprentice payroll tax rebate.*

| ID | Name & Age | Role | Base Salary & Allowances | Trade / Licences | Address (Brisbane / SEQ, QLD) | Start Date, Backstory & Career Progression | 
| ----- | ----- | ----- | ----- | ----- | ----- | ----- | 
| `KIP-015` | **Shane "Macca" McIntyre** (47) | Lead Commissioning Technician | $118,000 AUD + field/OT + Ute | QLD Electrical Licence; HV Switching | 34 Old Cleveland Rd, Carina QLD 4152 | **Started:** Aug 2019. Ex-Energex HV switching operator; leads final energization and utility witness testing on site. | 
| `KIP-016` | **Carlos Mendoza** (36) | Field Commissioning Technician | $108,000 AUD + field/OT + Ute | QLD Electrical Licence; Cert IV HV | 72 Beenleigh Rd, Kuraby QLD 4112 | **Started:** Mar 2020. Chilean-Australian sparky specializing in inverter commissioning and SCADA point-to-point testing. | 
| `KIP-017` | **Toby Williams** (32) | Field Commissioning Technician | $104,000 AUD + field/OT + Ute | QLD Electrical Licence; EWP | 18 Redcliffe Pde, Redcliffe QLD 4020 | **Started:** Jan 2021. Former mining FIFO electrician; manages regional site mobilisations and remote BESS diagnostics. | 
| `KIP-018` | **Katrina "Kat" Novak** (29) | Field Commissioning Technician | $102,000 AUD + field/OT + Ute | QLD Electrical Licence; Solar/Battery | 45 Sandgate Rd, Nundah QLD 4012 | **Started:** Oct 2021. Accredited grid-connect battery installer; leads C&I site handovers and client operator training. | 
| `KIP-019` | **Aiden O'Sullivan** (34) | Field Commissioning Technician | $105,000 AUD + field/OT + Ute | QLD Electrical Licence; HV Cable Jointing | 91 Ipswich Rd, Oxley QLD 4075 | **Started:** Jun 2022. HV cable jointer who terminates 11kV/33kV feeder connections between KGM enclosures and utility transformers. | 
| `KIP-020` | **Benjamin "Benji" Kupa** (28) | Field Commissioning Technician | $100,000 AUD + field/OT + Ute | QLD Electrical Licence | 23/110 Kingston Rd, Underwood QLD 4119 | **Started:** Feb 2024. Transferred from a commercial electrical contractor; handles site earthing and protection relay testing. | 
| `KIP-021` | **Tyson Clarke** (20) | 3rd-Year Electrical Apprentice (QLD) | $57,000 AUD + field/OT | Cert III Electrotechnology (TAFE QLD) | 64 Anzac Ave, Kallangur QLD 4503 | **Started:** Feb 2024. Regional site apprentice paired with Shane McIntyre; flagged for QLD 50% apprentice payroll tax rebate. | 
| `KIP-022` | **Jade Nguyen** (19) | 2nd-Year Electrical Apprentice (QLD) | $50,000 AUD + field/OT | Cert III Electrotechnology (TAFE QLD) | 17 Blunder Rd, Inala QLD 4077 | **Started:** Feb 2025. Top-of-class TAFE QLD student assisting field crews with telemetry wiring and commissioning logs. | 

#### `KIP-330` — Commercial & Estimating (4)

| ID | Name & Age | Role | Base Salary & Bonus | Education | Address (Brisbane, QLD) | Start Date, Backstory & Career Progression | 
| ----- | ----- | ----- | ----- | ----- | ----- | ----- | 
| `KIP-023` | **Malcolm Kerr** (50) | Commercial Manager | $172,000 AUD + 12% STI | BQuantitySurv, QUT; MConstrLaw | 122 Enoggera Tce, Paddington QLD 4064 | **Started:** Sep 2019. 25 years in civil/energy contracting; oversees subcontractor head-contracts, variation negotiations, and client credit limits. | 
| `KIP-024` | **Rachelle "Shelley" Tan** (39) | Senior Estimator | $138,000 AUD + 8% STI | BE (Electrical), QUT | 14/88 Jephson St, Toowong QLD 4066 | **Started:** Apr 2020. Builds first-principles EPC tender pricing and bill-of-quantities baselines for utility BESS bids. | 
| `KIP-025` | **Grant Morrison** (44) | Senior Estimator | $135,000 AUD + 8% STI | Dip. Project Management; Trade Cert | 58 Creek Rd, Mount Gravatt QLD 4122 | **Started:** Nov 2021. Former electrical contractor who prices civil works, cranage, and HV cabling packages. | 
| `KIP-026` | **Niamh Gallagher** (29) | Contract Administrator | $98,000 AUD + 6% STI | BBus (Construction Mgmt), QUT | 9/210 Montague Rd, West End QLD 4101 | **Started:** Jul 2022. Verifies subcontractor progress claims (with 5% retention holdbacks) for Payables and prepares client milestone invoices. | 

### A.4 Kestrel Pacific Pte Ltd (`KPL` — 14 Staff, Singapore)

*All 14 staff are employed in Singapore under local `SGD` contracts (excluded from Australian STP and payroll tax). Annual bonuses include standard 13th-month AWS (Annual Wage Supplement) plus performance variable bonus.*

#### `KPL-410` — Regional Management & Sales (5)

| ID | Name & Age | Role | Base Salary & Bonus (SGD) | Education | Address (Singapore) | Start Date, Backstory & Career Progression | 
| ----- | ----- | ----- | ----- | ----- | ----- | ----- | 
| `KPL-001` | **Wei-Jie Lim** (46) | Country Manager | $168,000 SGD + AWS + 15% STI | BEng (Electrical), NUS; MBA, SMU | 18 Meyer Rd, #12-04, Singapore 437928 | **Started:** Feb 2023 (KPL Launch Lead). Former regional director at a European switchgear firm; established KPL's Singapore office and ASEAN distributor network. | 
| `KPL-002` | **Aishah Binte Rahman** (35) | Senior ASEAN Account Manager | $96,000 SGD + AWS + sales comm. | BBus (Marketing), NTU | 412 Tampines St 41, #07-218, Singapore 520412 | **Started:** May 2023. Leads commercial BESS sales into Malaysia and Singapore data-centre backup power clients. | 
| `KPL-003` | **Daniel Tan** (32) | ASEAN Account Manager | $84,000 SGD + AWS + sales comm. | BEng (Mechanical), NTU | 205 Bishan St 23, #09-112, Singapore 570205 | **Started:** Sep 2023. Technical sales engineer covering industrial microgrid customers in Indonesia and Thailand. | 
| `KPL-004` | **Kavitha Subramaniam** (30) | ASEAN Account Manager | $80,000 SGD + AWS + sales comm. | BSc (Business), SIM-UOL | 88 Bukit Batok West Ave 8, #14-09, Singapore 658965 | **Started:** Mar 2024. Manages regional EPC partner accounts and coordinates factory acceptance visits to Newcastle. | 
| `KPL-005` | **Marcus Koh** (27) | ASEAN Account Manager | $72,000 SGD + AWS + sales comm. | BBus, SMU | 115 Punggol Field, #05-304, Singapore 820115 | **Started:** Jan 2025. Junior account manager focused on commercial solar-plus-storage distributors in Singapore. | 

#### `KPL-420` — Regional Procurement (3)

| ID | Name & Age | Role | Base Salary & Bonus (SGD) | Education | Address (Singapore) | Start Date, Backstory & Career Progression | 
| ----- | ----- | ----- | ----- | ----- | ----- | ----- | 
| `KPL-006` | **Jian-Hao "Jason" Ng** (39) | Lead Supplier Sourcing Specialist | $98,000 SGD + AWS + 8% STI | BSc (Supply Chain), NUS | 620 Woodlands Dr 52, #11-44, Singapore 730620 | **Started:** Mar 2023. Negotiates USD/EUR Tier-1 lithium-ion cell supply contracts with Chinese and Korean OEMs for KGM. | 
| `KPL-007` | **Siti Nurhaliza Aziz** (33) | Supplier Sourcing Specialist | $78,000 SGD + AWS + 6% STI | Dip. Logistics & Supply Chain, TP | 310 Jurong East St 32, #06-152, Singapore 600310 | **Started:** Jul 2023. Sources power-conversion inverters, cooling modules, and switchgear components across Asia. | 
| `KPL-008` | **Rakesh Pillai** (29) | Supplier Sourcing Specialist | $74,000 SGD + AWS + 6% STI | BBus (Logistics), RMIT-SIM | 54 Serangoon North Ave 4, #08-19, Singapore 555854 | **Started:** Feb 2024. Manages vendor quality audits, lead-time tracking, and intercompany purchase orders from KGM. | 

#### `KPL-430` — Logistics & Warehouse (4)

| ID | Name & Age | Role | Base Salary & Bonus (SGD) | Education / Licences | Address (Singapore) | Start Date, Backstory & Career Progression | 
| ----- | ----- | ----- | ----- | ----- | ----- | ----- | 
| `KPL-009` | **Hafiz Bin Ismail** (41) | Warehouse Supervisor | $68,000 SGD + AWS + 5% STI | Dip. Supply Chain Mgmt; Forklift Cert | 718 Jurong West St 71, #04-88, Singapore 640718 | **Started:** Apr 2023. Runs KPL's Tuas bonded warehouse and manages Weighted Average stock counts in Entry. | 
| `KPL-010` | **Pei-Shan "Sharon" Ong** (31) | Logistics Coordinator | $56,000 SGD + AWS + 5% STI | Dip. Maritime Business, SP | 240 Hougang St 22, #09-210, Singapore 530240 | **Started:** Jun 2023. Handles ocean-freight booking, dangerous-goods maritime declarations, and landed-cost freight allocations. | 
| `KPL-011` | **Arvind Kumar** (28) | Logistics Coordinator | $52,000 SGD + AWS + 5% STI | Higher Nitec (Logistics), ITE | 150 Yishun St 11, #03-114, Singapore 760150 | **Started:** Nov 2023. Coordinates Singapore customs clearance and container consolidation for shipments to Newcastle. | 
| `KPL-012` | **Cheryl Teo** (25) | Logistics Coordinator | $48,000 SGD + AWS + 5% STI | Dip. Business (Logistics), NP | 408 Clementi Ave 1, #10-05, Singapore 120408 | **Started:** Aug 2024. Tracks inbound OEM deliveries and ASEAN customer dispatch documentation. | 

#### `KPL-440` — Local Finance & Admin (2)

| ID | Name & Age | Role | Base Salary & Bonus (SGD) | Education | Address (Singapore) | Start Date, Backstory & Career Progression | 
| ----- | ----- | ----- | ----- | ----- | ----- | ----- | 
| `KPL-013` | **Grace Lim-Tan** (36) | Regional Accountant | $92,000 SGD + AWS + 8% STI | BAcc, NTU; CA (Singapore) | 92 Toa Payoh Lorong 4, #15-08, Singapore 310092 | **Started:** Apr 2023. Maintains KPL's SGD statutory books, reconciles SGD/USD bank accounts in Treasury, and prepares monthly packs for David Chen. | 
| `KPL-014` | **Nurul Huda Binte Salleh** (29) | Office & Admin Officer | $54,000 SGD + AWS + 5% STI | Dip. Business Admin, NYP | 512 Bedok North Ave 2, #07-166, Singapore 460512 | **Started:** Jun 2023. Coordinates local Singapore CPF payroll filings, office leases, and regional travel logistics. |