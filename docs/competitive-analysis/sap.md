# Competitive Assessment: SAP Business Suite

**Assessment date:** 2 January 2027  
**Entry baseline:** branch `main` at `aef5bf39460584fbeadbb848538e4691efc0c142`, reviewed 2 January 2027 after the merged implementation work listed in the latest refresh below. This supersedes the earlier `a6e8f4e40ce25bf3d95947e21772089ae403e3` baseline.  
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
| AP and AR | Payables, Receivables | Payables: implemented/verified within registry scope; Receivables: partial/unverified | Payables now has verified supplier, PO/receipt, matching, exception, payment-batch, Treasury handoff, settlement/return, reconciliation and reporting controls. Receivables remains a meaningful O2C subledger foundation, with full lifecycle scope still open. |
| Spend management, strategic sourcing and supplier networks | Payables and integration foundations | No full SAP-equivalent suite established | Supplier bills and purchasing are not equivalent to sourcing, contracts, supplier lifecycle and spend analytics |
| Travel and expense | No full equivalent identified | Absent / unverified | Potential integration boundary rather than assumed native requirement |
| External workforce management | No equivalent identified | Absent | Likely outside core ERP scope unless target customers require it |
| Inventory and stock accounting | Stock, Books | Stronger implementation foundation; verify advanced coverage | Inventory valuation and posting exist; do not infer advanced warehouse or supply-chain parity |
| Warehouse management | Stock | Implemented/verified within declared Stock scope; advanced WMS partial/absent | Stocktake approval/recount, warehouse movement history, FEFO, landed cost and stock-to-Payables receipt controls are evidenced. Do not infer SAP EWM-level orchestration, RF execution, waves or replenishment. |
| Supply chain planning and procurement planning | Stock, Payables, Projects | No integrated planning suite established | Demand/supply planning, scenario planning and optimisation are material gaps |
| Manufacturing execution and planning | No dedicated manufacturing domain identified | Absent | BOMs, routings, production orders, capacity planning, shop-floor execution and quality need separate product decisions |
| Transportation and logistics | No dedicated equivalent identified | Absent | Consider partner integration before native build |
| Product lifecycle management | No equivalent identified | Absent | Industry/product-engineering capability; not a default ERP requirement |
| Enterprise asset management | Assets | Implemented/verified for fixed-asset lifecycle; EAM breadth absent | Assets now has verified lifecycle and scoped reconciliation evidence, plus mounted Projects CIP commissioning and Leasing ROU synchronisation. This remains fixed-asset accounting, not maintenance management, work orders or asset performance management. |
| Project systems and project accounting | Projects | Implemented/verified within declared project/WBS and WIP scope; broader PSA partial/absent | Verified lifecycle transitions, persisted status history, scoped WIP reconciliation and approved CIP commissioning into Assets. Resource staffing, skills/capacity planning and full PSA/portfolio management are not established. |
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
| 2027-01-02 | Initial SAP portfolio-level comparison created. |
| 2027-01-02 | Refreshed against merged Stock, Payables/Treasury, Loans/Investments, platform-security, tracing and Business Action Lineage functionality through #1407; corrected stale capability interpretations and retained explicit verification limits. |


## 9. Entry source-backed capability assessment

The shared [Entry source-backed capability audit](entry-capability-audit.md) is the authoritative Entry evidence baseline for this comparison. It is pinned to main commit `a6e8f4e40ce25bf3d95947e21772089ae403e3e3` (2 January 2027).

The current registry records 13 canonical identity/governance entries: Entry.Core, Books and eleven operational domains. Six entries are now classified as implemented/verified at module level: Payables, Leases, Loans, Stock, Assets and Projects. Seven remain partial/unverified: Core, Books, Receivables, Payroll, Treasury, Tax and Investments. This is a conservative module-scope classification, not a feature count; partial modules still contain substantial working functionality.

### Revised interpretation of the major SAP comparisons

| SAP capability family | Entry evidence | Correct competitive interpretation |
|---|---|---|
| Finance and GL | Books journal commands, ledger integrity, periods, tax, FX, statements and posting rules; registry partial/unverified; #1029 | Meaningful financial core, not yet a claim of complete SAP Finance / close / consolidation parity |
| AP and spend | Payables registry scope now implemented/verified: supplier and bank-detail controls, PO/receipt lifecycle, invoice capture/matching/exceptions, payment batch approvals, production Treasury handoff, settlement/return state, control-balance reconciliation, reports and route authority; #1030, #1111, #1120 | A substantially complete scoped P2P/AP operational lifecycle. Still not strategic sourcing, supplier networks, supplier lifecycle management or a global payment factory; #1115, #1042 and #1054 remain explicit deferred boundaries. |
| AR and customer management | Receivables invoice, adjustment, receipt, application, credit/collections foundations; #1031 | O2C subledger foundation, not SAP Sales/Service/Marketing/Commerce parity |
| Treasury | Statement import/reconciliation, dual-control payments, statement-evidenced provider PAYMENT-to-Books posting, AP payment settlement/return integration and controlled remittance delivery; #1032, #1107, #1133, #1111 | More complete operational cash and payment lifecycle than the prior assessment; still not global liquidity management, treasury risk, broad bank connectivity or advanced cash optimisation |
| Inventory / warehouse | Stock is implemented/verified in its stated scope: FIFO/WAC, warehouse/UoM, fractional package conversion, immutable warehouse movement history, FEFO expiry exclusion, landed cost, stocktake approval/recount, action-level authority and Books tie-out; #1036, #1120 | Strongest direct SAP SCM overlap, now with stronger warehouse controls and Stock-to-Payables receipt security; still not manufacturing, MRP, EWM-scale orchestration or transportation planning |
| Assets / EAM | Assets lifecycle and scoped reconciliation verified; Projects CIP commissioning (#1114) and Leasing ROU asset sync (#1113) now mounted and recoverable; #1038 | Meaningful fixed-asset lifecycle plus two real cross-module asset-creation/synchronisation paths. Still not enterprise maintenance, work orders or asset performance management. |
| Projects | WBS/project lifecycle, persisted status history, book-scoped WIP reconciliation and approved CIP commissioning into Assets; #1039, #1114 | Project accounting and controlled capital commissioning are now verified in declared scope; not full SAP PS/PPM, resource staffing or portfolio optimisation. |
| HCM | Payroll gross-to-net and Books posting; #1035 | Payroll is not core HR, talent, recruiting, learning or workforce planning |
| Loans and leases | Loans lifecycle and Books contracts; Investments-validated hedge instruments (#1403); Leasing lifecycle and production ROU sync into Assets (#1034, #1113); #1033, #1298, #1366, #1368, #1369 | Both Loans and Leases are registry-implemented/verified within declared scope. These are specialist lending and lease accounting capabilities, not universal banking, enterprise risk or global lease administration. |
| Investments and Tax | Stage 1 trade/tax-lot workflows, scoped Books control-balance reconciliation and Investments lifecycle contract participation in Loan hedge-instrument validation; selected Australian workpapers and statutory calculations; #1040, #1126, #1403, #1037 | Specialist coverage with stronger cross-domain controls; corporate actions, broad portfolio management, global tax and enterprise regulatory breadth remain gaps |
| Platform / integration | Module-owned route authority, module GUID-bound producer identity, signed envelopes, durable outbox/retry, durable trace propagation, webhook egress policy, broker-independent messaging, Business Action Lineage and mounted module-to-Books E2E report evidence; #1108, #1107, #1111, #1120, #1127, #1329, #1372–#1375, #1387, #1389, #1406 | Stronger governance, integration and observability foundations. #1127's mounted E2E proof is now merged; this verifies representative workflows, not universal lineage coverage. Still not SAP BTP's managed integration ecosystem or broad connector catalogue. |

### Material SAP gaps confirmed by the repository map

The reviewed canonical module registry, 12 module specifications, app inventory and feature guide do not establish native Entry equivalents for:
- Enterprise manufacturing execution, MRP, production planning and quality management.
- Advanced transportation management and global logistics network.
- Full strategic sourcing and supplier lifecycle/network management.
- Full HCM and talent management.
- Full CRM, marketing automation, commerce and customer service.
- Enterprise data fabric/warehouse and broad AI-agent platform.
- SAP-scale industry solutions and sustainability management.

Treat these as **absent from the current product map**, not automatically as approved Entry roadmap requirements. Decide native, integrate, partner, defer or exclude based on Entry's target customers.

### Evidence and limits

The detailed source paths, test references, event/receiver-only distinctions and current issue ownership are in [entry-capability-audit.md](entry-capability-audit.md). The test inventory was inspected but tests were not re-executed as part of this audit. Do not claim fresh test execution or production certification.


### Current platform-security evidence update

The current-main refresh adds module-owned action-authority policy files and route-level enforcement across all eleven extracted satellite modules, supported by the closed #1137 workstream and a route-authority contract test. This strengthens Entry's least-privilege/API governance position, but does not imply complete business-process parity or full end-to-end security assurance. A narrow reverse-direction assertion defect in that contract test is separately tracked by [#1404](https://github.com/chrissherlock/entry/issues/1404); until fixed and verified, do not claim the test proves complete bidirectional policy/route parity.

### Financial reporting standards and statutory compliance

A critical qualification applies to the Books comparison. Entry's own [IFRS & AASB Conformance Specification](../specs/ifrs-and-aasb-conformance.md), under [#1337](https://github.com/chrissherlock/entry/issues/1337), explicitly states that Entry is **not currently conformant with IFRS or AASB** at its declared `631c85a4` baseline. It records 0 standards complete, 17 partial, 23 non-conformant and 14+ requiring scope decisions.

This materially limits any claim of parity with SAP Finance for statutory reporting, consolidation, financial statement presentation and disclosure. In particular, Entry's Australian AASB 1060 Tier 2 Simplified Disclosure capability is classified as non-conformant; this is a major gap for an Australian SME proposition. Relevant remediation is already owned by #1337 and its children, including #1338–#1365 and #1378–#1382. Do not create duplicate standards issues from this competitor assessment.

The comparison is about product capability, not a claim that every SAP deployment is automatically compliant. SAP configuration, jurisdictional content, licensed products and customer implementation determine the actual reporting outcome.


### Business-action lineage and audit-report update

Current main `a6e8f4e40ce25bf3d95947e21772089ae403e3e3` now includes [ADR-0041](../adr/0041-business-action-lineage-registry-and-report.md) and the durable [Business Action Lineage and Reporting](../specs/business-action-lineage-and-reporting.md) contract. Entry has a root Business Action ID, append-only evidence pointers, shared Books outbox propagation, a read-only report engine, report-generation audit, per-evidence permission/access-tier filtering and an audit-trail **View action report** entry point.

The subsequent merged [#1127 mounted end-to-end proof](https://github.com/chrissherlock/entry/pull/1410) now exercises real mounted module-to-Books workflows, including Payables outbox delivery, Books inbox/journal reconciliation, audit-report navigation, rejected-request partial reporting, timeout-after-commit replay and Stock reversal correction. This closes the previously outstanding AC-05.1 evidence gap. Treat lineage as verified for the tested representative workflows, not as proof that every module and external integration is universally covered.


### Current-main functionality refresh — 2 January 2027

This refresh supersedes the earlier feature-level interpretation where the merged implementation below changes Entry's actual capability. The source-backed status is materially stronger in several areas than the first portfolio crosswalk suggested:

- **Stock / warehouse execution:** #1036 is now closed with its declared Stock scope verified. In addition to FIFO/WAC, landed cost and Books tie-out, the completed work includes stocktake approval/recount/posting, immutable warehouse movement history, fractional package-to-base-unit conversion, FEFO expiry exclusion and action-level Stock authority. #1120 adds a secured Stock-to-Payables receipt-confirmation contract with signed envelope and receiver enforcement. This improves warehouse/inventory control depth but does not create MRP, manufacturing execution, advanced WMS or transportation management.
- **Payables / payment execution:** #1111 establishes a mounted signed Payables-to-Treasury handoff, including producer/receiver identity, payload digest, entity/ledger/currency/source-account validation, idempotent delivery, acknowledgement, retry and dead-letter behaviour. The earlier description of a bare handoff or wholly missing settlement seam is now stale. Payables remains a partial module, and this does not add sourcing, supplier networks or bank connectivity.
- **Treasury / bank-evidenced posting:** #1133 adds the provider PAYMENT statement-evidence path into Books, with posting-rule-controlled debit selection and persisted Books event/journal acknowledgements. Combined with #1111 and the existing settlement/return work, this is a more complete payment-to-ledger lifecycle than the prior assessment recorded. Treasury still lacks the breadth of global liquidity, treasury risk and enterprise bank connectivity.
- **Loans / financial instruments:** #1298, #1366, #1368 and #1369 extend Loan control-account roles, scoped API boundaries, Books posting contracts, approved modification accounting and lifecycle evidence. #1403 adds validation of hedge instruments through the Investments lifecycle contract. These are meaningful specialist finance capabilities, not proof of a full SAP Treasury and Risk Management or enterprise investment-management suite.
- **Cross-module security and platform controls:** #1372 hardens webhook destination egress policy; #1373–#1375 propagate trace context through module, client, worker and outbox paths; #1387 enforces module-owned route authority; #1389 documents broker-independent messaging architecture. These materially improve security, observability and integration foundations, but do not equal SAP BTP's managed integration, workflow and ecosystem breadth.
- **Business Action Lineage:** #1406 adds durable root Business Action IDs, append-only evidence pointers, Books outbox propagation, a permission/access-tier-filtered read-only action report and report-generation audit. This strengthens the audit proposition. Do not describe lineage as proven end-to-end for every workflow: #1127 remains 4/5, with its final mounted module-to-Books workflow proof still outstanding.

### Revised competitive conclusion

The earlier assessment understated Entry's progress in controlled inventory, cross-module payment execution, specialist lending accounting, integration security and operational traceability. The corrected comparison is not “Entry is only a ledger plus disconnected subledgers”: the repository now demonstrates increasingly integrated, signed, scoped and auditable workflows between operational modules and Books.

The remaining competitive gap is primarily **breadth and enterprise scale**, not absence of all integration. SAP retains substantial advantages in global finance/localisation, consolidation and close, strategic sourcing and supplier networks, advanced warehouse/manufacturing/supply-chain execution, HCM, CRM/CX, enterprise planning/data, managed integration ecosystem and industry solutions. Entry's Australian statutory reporting conformance remains a separate material limitation; the current AASB/IFRS conformance specification must be read independently and no compliance claim should be inferred from these workflow improvements.

The module registry's partial/unverified classifications are not silently upgraded by this competitive refresh. They remain the formal module-level status until each owning lifecycle issue and registry evidence is reconciled.


### Revised competitive interpretation after 2 January 2027 lifecycle merges

The baseline has moved materially since PR #1407. The following merged implementation work is now part of `main` at `aef5bf39460584fbeadbb848538e4691efc0c142`:

- **Payables (#1030):** the registry now marks Payables implemented/verified within its declared scope. Evidence includes supplier bank-detail controls and history, PO amendment/cancellation/closure, partial and service receipt validation, invoice match-exception waiver controls, payment batch approval and handoff, settlement/return state, book-scoped ageing and supplier statement reporting, and positive/negative route-authority tests. The separate Payables→Projects WBS attribution (#1115), production Treasury→Payables bank-settlement callback (#1042) and full v2 DSL workbench (#1054) remain explicit boundaries. Do not call the entire spend-management suite complete.
- **Projects (#1039):** the registry now marks Projects implemented/verified for its declared scope. Project/WBS amendments and status history are persisted; lifecycle transitions and closure/cancellation are guarded; WIP reconciliation requires explicit authorised book/entity scope and filters by project, ledger and as-of date. This is stronger project accounting, but not full SAP PS/PPM or professional-services automation.
- **Projects→Assets CIP (#1114):** approved commissioning now follows a durable request/approval/dispatch path with maker-checker control, source-cost snapshot/version validation, idempotent recovery and a mounted main-application test. Assets creates the sourced fixed asset without duplicate outbox emission, and Books receives the validated CIP-to-fixed-asset transfer. This is a real integrated capital-project workflow, not merely a declared event.
- **Leasing (#1034, #1113):** Leasing is now registry-implemented/verified within its declared lifecycle scope. Worker lifecycle cleanup and mounted route-authority tests are covered. Production ROU synchronisation to Assets is wired through a mounted route, persists source identity/scope/version and supports replay, stale-version rejection and modification/termination updates. This strengthens the lease-to-fixed-asset lifecycle without implying a full global lease-administration product.
- **Assets (#1038):** Assets is now registry-implemented/verified within its declared fixed-asset scope, with lifecycle evidence, explicit book/entity-scoped control reconciliation and corrected approval authority for depreciation, impairment, disposal and reversal. CIP commissioning and Leasing ROU synchronisation extend its cross-module lifecycle coverage. Enterprise maintenance management remains outside this evidence.
- **Business Action Lineage (#1127):** the mounted E2E acceptance gate is now merged. Real mounted Payables and Stock workflows reach Books, and tests reconcile Books inbox/journal records with source-module outcomes while exercising report navigation, rejected requests, timeout-after-commit replay and correction/reversal behaviour. This replaces the earlier synthetic-evidence-only limitation.

### Revised registry position

The current canonical module registry now marks **6 of 13 entries implemented/verified**: Payables, Leases, Loans, Stock, Assets and Projects. **7 of 13 remain partial/unverified**: Entry.Core, Books, Receivables, Payroll, Treasury, Tax and Investments. This is a significant improvement over the prior 2-of-13 registry baseline, but it is still a module-scope measure rather than a feature count. In particular, Books remains partial/unverified despite many working accounting workflows; no inference of full SAP Finance parity is justified.

### Updated competitive conclusion

Entry's competitive position has advanced from a set of promising subledgers and integration foundations to a more demonstrably connected operational ERP. The strongest new evidence is not just more screens or isolated features: Payables has a verified scoped procure-to-pay lifecycle; Projects can reconcile WIP and commission CIP into Assets; Leasing synchronises ROU assets into Assets; and the mounted Business Action Lineage tests demonstrate real source-module-to-Books evidence and reconciliation. These capabilities improve Entry's credibility in operational control and accounting integration.

SAP's advantage remains substantial in product breadth, global deployment scale, manufacturing and supply-chain planning/execution, strategic sourcing and supplier networks, enterprise asset maintenance, HCM, CRM/CX, analytics/planning, industry solutions and managed integration ecosystem. Entry's Australian statutory reporting conformance remains a material independent limitation. The assessment should therefore be read as **stronger integrated ERP foundations, not broad SAP parity**.
