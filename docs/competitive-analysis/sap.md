# Competitive Assessment: SAP Business Suite

**Assessment date:** 2 January 2027  
**Entry baseline:** branch `main`; exact assessed commit to be pinned during feature-level source verification  
**Assessment type:** Portfolio and capability-family baseline  
**Confidence:** Preliminary — vendor portfolio scope verified; Entry feature-level verification incomplete

## 1. Competitor perimeter

“SAP” is not one ERP product. SAP's current portfolio spans a core cloud ERP and multiple line-of-business, data, platform, AI, process-transformation and industry offerings. The assessment therefore treats the full SAP enterprise application landscape as the competitor perimeter, while distinguishing the core ERP from adjacent products.

Major capability families include:

1. Cloud ERP and finance.
2. Spend management, procurement, supplier collaboration, travel and expense, and external workforce.
3. Supply chain planning, manufacturing, logistics, warehouse and transportation.
4. Human capital management.
5. Customer experience: sales, service, commerce and marketing.
6. Data management, analytics, enterprise planning and reporting.
7. Technology platform, integration, application development and automation.
8. Business AI and AI-agent capabilities.
9. Business process transformation and process mining.
10. Sustainability management and industry-specific solutions.

SAP's public portfolio describes Cloud ERP, finance, supply chain, Business Technology Platform, procurement, HR, customer experience, analytics and Business AI as major product categories. SAP Business Suite positions these as connected applications and platforms, not simply a single monolithic ERP SKU.

## 2. Executive assessment

SAP's competitive strength is breadth and depth across complex enterprise operating models: multinational finance, procurement and spend, manufacturing, logistics, workforce, customer experience, analytics, integration and industry-specific processes.

Entry's current centre of gravity is different: a self-hosted/local-first financial system of record with operational domain modules, API-first integration, isolated data stores, role and SoD controls, auditability and a Personal/Business presentation ambition.

The comparison should therefore not be read as “Entry must become SAP”. The strategic question is which integrated business outcomes Entry intends to own natively, which it should expose through stable integration contracts, and which are deliberately outside its market.

### Preliminary positioning

| Dimension | SAP portfolio | Entry current direction | Initial interpretation |
|---|---|---|---|
| Product breadth | Broad enterprise application and platform portfolio | Focused ERP with Books, operational domains and shared platform | SAP is substantially broader |
| Financial authority | Deep enterprise finance and controlling capabilities | Books is intended as central financial system of record | Strong architectural alignment; detailed parity unverified |
| Operational subledgers | Extensive domain products and integrated processes | Eleven operational domain modules around Books | Entry has a meaningful domain model; workflow depth varies |
| Enterprise scale | Designed for complex global enterprises and large deployments | Local-first/self-hosted, alpha-stage product | Different target and operating model |
| Integration/platform | Extensive SAP platform and ecosystem | OpenAPI, integration identities, outbox/webhooks and platform controls | Different scale and ecosystem; verify end-to-end contracts |
| HCM/CX/spend | Dedicated broad product families | Partial payroll/commercial capabilities; no equivalent full suite established | Major breadth gaps |
| Manufacturing/logistics | Deep planning, execution and industry coverage | Stock/inventory and commercial foundations; manufacturing suite not established | Major capability gaps |
| Data/AI | Dedicated enterprise data, analytics and AI portfolio | Reporting and platform foundations; no equivalent enterprise data/AI suite established | Major breadth gaps |
| Deployment | Primarily enterprise cloud and managed deployment options across portfolio | Local-first/self-hosted positioning | Potential differentiation, with operational trade-offs |

## 3. Capability-family crosswalk

The table below is a **first-pass portfolio-level crosswalk**, not a claim that every individual Entry workflow has been verified.

| SAP family / business capability | Entry mapping | Preliminary Entry status | Assessment |
|---|---|---|---|
| General ledger, journals and financial statements | Books | Partially implemented at module level; feature-level verification required | Central functional overlap; verify close, controls, dimensions, consolidation and reporting depth |
| Financial close, account reconciliation and treasury | Books, Treasury | Partial / unverified | Verify full period close, reconciliations, liquidity, cash forecasting and exception handling |
| AP and AR | Payables, Receivables | Partial / unverified | Core overlap; verify complete procure-to-pay and order-to-cash lifecycles |
| Spend management, strategic sourcing and supplier networks | Payables and integration foundations | No full SAP-equivalent suite established | Supplier bills and purchasing are not equivalent to sourcing, contracts, supplier lifecycle and spend analytics |
| Travel and expense | No full equivalent identified | Absent / unverified | Potential integration boundary rather than assumed native requirement |
| External workforce management | No equivalent identified | Absent | Likely outside core ERP scope unless target customers require it |
| Inventory and stock accounting | Stock, Books | Stronger implementation foundation; verify advanced coverage | Inventory valuation and posting exist; do not infer advanced warehouse or supply-chain parity |
| Warehouse management | Stock | Partial / unverified | Verify directed putaway/picking, waves, replenishment, RF workflows, cycle counting and multi-site execution |
| Supply chain planning and procurement planning | Stock, Payables, Projects | No integrated planning suite established | Demand/supply planning, scenario planning and optimisation are material gaps |
| Manufacturing execution and planning | No dedicated manufacturing domain identified | Absent | BOMs, routings, production orders, capacity planning, shop-floor execution and quality need separate product decisions |
| Transportation and logistics | No dedicated equivalent identified | Absent | Consider partner integration before native build |
| Product lifecycle management | No equivalent identified | Absent | Industry/product-engineering capability; not a default ERP requirement |
| Enterprise asset management | Assets | Partial | Fixed-asset accounting is not equivalent to maintenance management, work orders and asset performance |
| Project systems and project accounting | Projects | Partial | Verify resource planning, project billing, revenue recognition, cost control and portfolio planning |
| HR and talent management | Payroll | Partial overlap only | Payroll is not a complete HCM suite; core HR, recruiting, talent, learning and workforce planning are not established |
| Customer experience / CRM | Commercial lifecycle and Receivables | Partial overlap | Quotes, orders, deliveries and invoicing do not constitute full sales CRM, marketing, commerce and service |
| Tax and compliance | Tax, Payroll, Books | Partial | Verify jurisdictions, statutory reporting, tax determination, audit and regulatory change lifecycle |
| Enterprise analytics and planning | Books reports, budgets, operational reports | Partial / unverified | Financial statements and budgets are not equivalent to enterprise planning, data warehouse and analytics platform |
| Integration and application platform | Entry.Core and integration services | Different approach; significant foundation | Compare identity propagation, event governance, retries, observability, developer lifecycle and ecosystem |
| Process automation and transformation | Workflow/approval foundations | Partial / unverified | Verify orchestration, process mining, workflow authoring and cross-system automation |
| Business AI and agents | No equivalent enterprise AI platform identified | Absent / early-stage | Product strategy decision; do not create a feature commitment from vendor positioning alone |
| Sustainability management | Sustainability scope has separate design work | Designed / not established as operational capability | Treat as separate product-scope decision, not presumed core ERP parity |
| Industry solutions | Australian workflow foundations | Narrow / not comparable in breadth | Prioritise specific customer verticals rather than trying to cover every SAP industry |

## 4. Entry architecture and potential differentiation

The following are candidate differentiators, not proven competitive advantages:

- **Local-first/self-hosted operation:** may appeal to customers who value local control and reduced dependence on a large cloud ERP deployment. This must be balanced against backup, security operations, availability, remote access and support obligations.
- **Books as a clear financial authority:** a central ledger authority with domain-owned operational records can make posting ownership explicit. It is only a differentiator if all cross-module posting, identity, reconciliation and audit contracts are reliable.
- **Explicit identity, permissions and SoD:** Entry's dual-duty and module-level permission model may provide a coherent control architecture for smaller organisations. End-to-end enforcement and audit provenance must be verified before making a market claim.
- **Personal and Business lenses:** progressive disclosure could lower the learning barrier while preserving accounting correctness. This is a UX proposition, not a substitute for functional coverage.
- **API-first integration:** stable contracts and transparent event processing may suit customers who want composability. SAP's platform and partner ecosystem are much broader, so Entry should compete on clarity and maintainability rather than ecosystem size.
- **Accountancy learning and onboarding:** integrated education may help users understand the financial consequences of operational activity. This should be assessed as a product differentiator in its own right.

## 5. Strategic implications

### Tier 1 — Core ERP integrity and customer outcomes

Prioritise complete, dependable workflows across Books, AP, AR, Treasury, Stock, Assets, Projects, Payroll, Tax, Loans, Leases and Investments, together with identity, audit, controls, reporting, multi-entity and integration foundations.

### Tier 2 — Selective extended ERP

Consider deeper procurement, CRM/sales, workforce, warehouse execution, manufacturing, service and planning only where target-customer demand and product strategy justify ownership.

### Tier 3 — Ecosystem and specialist capabilities

Prefer integration or partners for broad travel, contingent workforce, advanced logistics, PLM, enterprise data platforms, specialist sustainability, industry networks and large AI-agent ecosystems unless a compelling Entry-specific use case emerges.

These tiers are strategic hypotheses, not approved roadmap commitments.

## 6. Evidence and sources

Official SAP sources consulted:

- [SAP product portfolio](https://www.sap.com/products.html)
- [SAP Business Suite](https://www.sap.com/products/business-suite.html)
- [SAP's explanation of its product categories](https://www.sap.com/about/what-is-sap.html)
- [SAP Business Suite learning overview](https://learning.sap.com/courses/exploring-ai-driven-lead-to-cash-in-sap-customer-experience/introducing-sap-business-suite_b6bdb5b0-9c4f-48fc-b237-0e375298ec7b)

These sources describe SAP's public portfolio and positioning. They do not prove that every product is included in every SAP package, region or customer deployment.

## 7. Entry evidence still required

Before this assessment can be treated as a feature-level competitive baseline, inspect each mapped Entry capability against:

- Current source implementation and module ownership.
- Public API and event contracts.
- Current module specifications and ADRs.
- Unit, integration, contract and browser tests.
- End-to-end lifecycle behaviour, including accounting postings and reconciliation.
- Existing issue/acceptance-criterion ownership, especially #1329 and #1330.

Do not create new remediation issues from this assessment until each proposed gap is reconciled against existing issues and the target product boundary.

## 8. Change log

| Date | Change |
|---|---|
| 2027-01-02 | Initial SAP portfolio-level comparison created. Feature-level Entry verification remains outstanding. |
