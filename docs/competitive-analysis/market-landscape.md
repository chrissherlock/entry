# ERP Market Landscape — Entry Competitive Position

**Assessment date:** 2 January 2027  
**Entry source baseline:** `aef5bf39460584fbeadbb848538e4691efc0c142` (main implementation baseline; later commits in this documentation refresh do not change product code).  
**Assessment type:** Market-wide portfolio screen and strategic positioning, not a completed feature-by-feature certification.  
**Status:** Initial landscape; detailed vendor assessments should follow using the capability-register standard in [README](README.md).

## 1. Executive assessment

Entry competes in a crowded ERP market, but not against one homogeneous category. The market includes:
- broad cloud business suites for small and midsize organisations;
- finance-led platforms with specialist operational integrations;
- Australian/New Zealand mid-market ERP products with local compliance and industry editions;
- product-centric manufacturing/distribution ERPs;
- enterprise platforms for global, asset-intensive and highly regulated organisations;
- specialist finance/HCM/project platforms that are ERP-adjacent rather than complete operational ERPs.

Entry's current differentiator is its emerging architecture for controlled operational-to-financial workflows: specialised business domains, explicit authority boundaries, validated cross-module events, durable outbox/retry patterns, book-scoped reconciliation and Business Action Lineage. The strongest recently verified module scopes are Payables, Leases, Loans, Stock, Assets and Projects. Seven of thirteen canonical registry entries remain partial/unverified. This is not a claim that the other domains lack functionality; it is a statement about module-level verification.

**Initial positioning:** Entry is best benchmarked first against the Australian mid-market and modular cloud ERP segment (MYOB Acumatica, Microsoft Dynamics 365 Business Central/Wiise, Oracle NetSuite, Pronto Xi, Sage Intacct/X3 and Odoo), while borrowing capability benchmarks from specialist manufacturing, asset and enterprise suites (Epicor, Infor, IFS, TechnologyOne, SAP and Oracle Fusion). Workday is an important finance/HCM adjacent benchmark, not a like-for-like operational ERP comparator.

There is not yet sufficient evidence to rank Entry above or below these products overall. The present assessment identifies where each vendor is structurally stronger and where Entry has a plausible product proposition; it does not invent feature parity scores.

## 2. Market segments and competitor set

The comparator set is deliberately broader than the first SAP and NetSuite assessments. ISG's 2026 ERP Buyers Guides evaluated 24 providers across general ERP, financial management and manufacturing categories, including Acumatica, Aptean, Certinia, Deltek, Epicor, Exact, Forterro, IFS, Infor, Microsoft, Oracle, QAD, Sage, SAP, TechnologyOne, Unit4 and Workday. This is useful evidence that the market is segmented rather than a simple top-five contest. See [ISG's 2026 ERP Buyers Guides announcement](https://ir.isg-one.com/news-market-information/press-releases/news-details/2026/AI-Software-Connectivity-Enhance-ERP-Platforms-ISG-says/default.aspx).

For Entry's likely Australian mid-market relevance, the initial comparator set is:

| Product family | Market role | Why it matters to Entry | Initial competitive pressure |
|---|---|---|---|
| [Microsoft Dynamics 365 Business Central](https://www.microsoft.com/en-au/dynamics-365/products/business-central/) / Dynamics 365 Finance & Supply Chain | SMB/mid-market through enterprise Microsoft ecosystem | Core finance, inventory, purchasing, projects and manufacturing; extensive Microsoft/Power Platform ecosystem | High |
| [MYOB Acumatica](https://www.myob.com/au/erp-software/products/myob-acumatica) | ANZ mid-market cloud ERP | Direct local competitor with finance, inventory, projects, payroll/workforce, CRM and local GST/BAS/STP positioning | Very high |
| [Oracle NetSuite](oracle-netsuite.md) | Cloud mid-market/global business suite | Strong direct benchmark for unified finance, multi-entity, inventory, procurement, order management, CRM and PSA | Very high |
| [Pronto Xi](https://www.pronto.net/products/pronto-xi-erp/) | Australian mid-market, industry-oriented ERP | Local provider with finance, supply chain, manufacturing, payroll and BI; strong local operational context | High |
| [Sage Intacct](https://www.sage.com/en-au/sage-business-cloud/intacct/) | Finance-led mid-market platform | Strong multi-entity finance, dimensional reporting, controls and close; a direct Books benchmark, though not a full operational ERP alone | High for Books |
| [Sage X3](https://www.sage.com/en-au/sage-business-cloud/sage-x3/) | Mid-market product/manufacturing/distribution ERP | Finance plus manufacturing, inventory, traceability and multi-country operations | High for Stock/Payables/operations |
| [Odoo](https://www.odoo.com/) | Modular, extensible SMB/mid-market suite | Broad app catalogue across accounting, inventory, manufacturing, projects, HR and commerce; competes on breadth and modularity | High |
| [TechnologyOne](https://www.technology1.com/) | Australian SaaS ERP, public sector and asset/project-intensive organisations | Financials, supply chain, HR/payroll, EAM, budgeting and sector-specific suites; important Australian institutional benchmark | Medium–high in target sectors |
| [Epicor Kinetic](https://www.epicor.com/en/products/enterprise-resource-planning-erp/epicor-kinetic/) | Manufacturing-centric ERP | Deep discrete/process/make-to-order manufacturing, production planning and shop-floor operations | High in manufacturing |
| [Infor CloudSuite](https://www.infor.com/en-au/solutions/erp) | Industry-specific manufacturing/distribution enterprise ERP | Strong micro-vertical operations, production, WMS, MES, quality and supply-chain depth | High in product-centric sectors |
| [IFS Cloud](https://www.ifs.com/) | Asset-intensive, service and project-centric enterprise suite | Benchmark for enterprise asset management, field service, complex projects and industrial operations | Medium–high in asset-intensive sectors |
| [Workday Financial Management](https://www.workday.com/en-us/products/financial-management.html) | Finance/HCM/planning cloud platform | Benchmark for global finance, accounting lineage, close, controls, planning and HCM; not a full warehouse/manufacturing ERP comparator | Medium; finance/HCM benchmark |
| [SAP Business Suite](sap.md) / Business One | SMB through global enterprise portfolio | Broadest enterprise reference across finance, procurement, manufacturing, supply chain, HCM, CX and platform ecosystem | Strategic benchmark |
| [Oracle Fusion Cloud ERP](https://www.oracle.com/erp/) | Upper-mid-market/global enterprise ERP | Benchmark for global finance, procurement, EPM, risk, project management and enterprise automation | Strategic benchmark |

Australian market context also matters. The iStart 2025–26 A/NZ installed-base guide lists MYOB, Microsoft, SAP, Oracle, Sage, Pronto, Infor and Epicor among the larger installed ERP vendor groups. These counts are vendor-supplied or industry-derived and should be treated as directional rather than audited market share: [iStart A/NZ ERP Market Share guide](https://istart.co.nz/wp-content/uploads/2026/08/2025-ERP-Buyers-Guide_Market-Share.pdf). NetSuite's Australian market overview also identifies MYOB Acumatica, Pronto Xi, Business Central, SAP Business One and Sage Intacct as relevant local alternatives: [NetSuite — Australian ERP market overview](https://www.netsuite.com.au/portal/au/resource/articles/erp/australian-erp-market.shtml). As a vendor-authored source, that overview is useful for product descriptions, not neutral ranking.

## 3. Product-family assessments

### 3.1 Microsoft Dynamics 365 Business Central and Finance & Supply Chain

**Competitive position:** One of Entry's most important platform competitors because Microsoft combines a credible mid-market ERP with a large productivity, cloud, analytics, low-code and partner ecosystem.

Business Central's official product material describes connected finance, purchasing, vendor management, inventory, warehouse processes, order fulfilment, projects and manufacturing, with extensions and Microsoft ecosystem integration. Dynamics 365 Finance and Supply Chain Management extend this into larger and more complex enterprises.

**Where Microsoft is stronger than Entry today**
- Broader end-to-end order-to-cash, procurement, warehouse and production functionality in a packaged product.
- Mature Microsoft 365, Azure, Power Platform, Power BI, identity and partner integration story.
- Larger implementation, ISV and support ecosystem.
- More mature commercial packaging, localisation options and deployment/operations model.

**Where Entry has a potentially differentiated proposition**
- Explicit module ownership and financial authority boundaries rather than treating all business operations as one undifferentiated application surface.
- Business Action Lineage and controlled source-to-Books evidence for representative workflows.
- A deliberately bounded, inspectable event and posting architecture.

**Key Entry gaps to assess:** production scheduling/MRP, full sales order lifecycle, advanced warehouse management, multi-company consolidation, bank reconciliation breadth, Microsoft ecosystem connectors, partner extensibility, localisation and cloud operational assurances.

**Initial disposition:** Benchmark Business Central closely for the Australian mid-market; treat Dynamics 365 Finance/SCM as an enterprise ceiling benchmark rather than a near-term parity target.

### 3.2 MYOB Acumatica

**Competitive position:** Probably the most important Australian-localised direct competitor to study alongside NetSuite and Business Central. MYOB positions Acumatica for ANZ mid-sized businesses and describes finance, inventory/distribution, projects, workforce/payroll, CRM and local GST/BAS/STP support.

**Where MYOB Acumatica is stronger than Entry today**
- Broad packaged integration across finance, operations, payroll/workforce, CRM and industry editions.
- Australian and New Zealand localisation and an established local implementation/support channel.
- More mature customer-facing product packaging and industry-specific configuration.
- Wider out-of-the-box distribution, construction and manufacturing workflows.

**Where Entry may differentiate**
- More explicit technical separation of domain authority and accounting acceptance.
- A transparent source-backed engineering model and durable business-action provenance.
- Potentially narrower, more controlled financial event contracts.

**Key Entry gaps to assess:** Australian payroll/statutory end-to-end assurance, GST/BAS workflow completeness, modern award interpretation, CRM, sales/order management, manufacturing, construction contract administration, mobile field service, partner marketplace and production SaaS operations.

**Initial disposition:** Highest-priority detailed Australian competitor assessment. Do not assume Entry's payroll or Tax module is equivalent to MYOB's advertised local compliance simply because similarly named functions exist.

### 3.3 Oracle NetSuite

**Competitive position:** Direct cloud ERP benchmark for a growing business seeking integrated financials, inventory, procurement, order management, CRM, commerce, PSA and multi-subsidiary operations.

**Relative advantage:** NetSuite's unified cloud suite, OneWorld multi-subsidiary and multi-currency capabilities, global commercial maturity, broad implementation ecosystem and packaged operational workflows.

**Entry opportunity:** More explicit source-module ownership, controlled posting authority, recoverable business-event delivery and business-action audit lineage could form a differentiated control architecture. This must be tested against NetSuite's actual transaction controls, workflows, audit trails and integration capabilities before claiming superiority.

**Key Entry gaps:** global subsidiary consolidation, intercompany automation, full order-to-cash, CRM/commerce, procurement breadth, EPM, global tax/localisation, reporting ecosystem and SaaS scale/availability.

**Initial disposition:** Continue as a primary direct competitor; prioritise multi-entity, accounting, procurement, inventory and project lifecycle comparisons.

### 3.4 Pronto Xi

**Competitive position:** A particularly relevant Australian incumbent for organisations with complex inventory, distribution, manufacturing, mining, resources and operational workflows. Pronto describes an integrated ERP across finance, supply chain, manufacturing, payroll and reporting, with cloud-hosted and on-premises deployment choices.

**Where Pronto is stronger**
- Australian market tenure and local delivery/support experience.
- Industry-specific processes for mining, resources, manufacturing and distribution.
- Broader packaged supply-chain and operational capabilities.
- Established reporting/BI and implementation experience.

**Entry opportunity:** A modern, auditable, modular architecture with clearly defined financial authority could be attractive if Entry can prove lower complexity without sacrificing operational depth.

**Key Entry gaps:** industry-specific operational workflows, advanced warehousing, production control, mining/resources processes, payroll localisation, deployment maturity and partner ecosystem.

**Initial disposition:** High-priority Australian competitor; perform a vertical-specific assessment, not just a generic module checklist.

### 3.5 Sage Intacct and Sage X3

These are two materially different comparators and must not be collapsed into one ERP product.

**Sage Intacct** is a finance-led benchmark. Its Australian product material emphasises multi-entity accounting, multi-currency consolidation, dimensional reporting, AP automation, financial controls and close. It is relevant to Entry.Books and financial control architecture, but should not be treated as a complete operational ERP without the surrounding integrations.

**Sage X3** is a broader product-centric ERP for manufacturing and distribution, with finance, inventory, supply chain, production, traceability, multi-site and multi-country capabilities.

**Entry implications**
- Intacct sets a demanding benchmark for multi-entity finance, dimensional reporting, consolidation and close automation.
- X3 sets a stronger benchmark for product lifecycle, manufacturing, lot/batch traceability and integrated supply operations.
- Entry must decide whether to compete as a complete operational ERP, a finance-led platform with controlled domain modules, or a combination that is explicit about which capabilities are native versus integrated.

**Initial disposition:** Two separate assessments: Sage Intacct (Books/finance) and Sage X3 (manufacturing/distribution).

### 3.6 Odoo

**Competitive position:** A broad modular application suite with a low-friction entry point, large catalogue of business apps and open-source extensibility. It competes strongly on breadth, modularity, customisation and accessibility to smaller businesses.

**Where Odoo is stronger**
- Broad packaged application coverage: CRM, sales, purchase, inventory, manufacturing, accounting, HR, website and commerce.
- Large community and partner ecosystem, with substantial customisation options.
- Accessible entry point for smaller businesses and modular adoption.

**Entry opportunity:** Stronger explicit financial authority, event contract governance, source-to-ledger evidence and predictable controls could distinguish Entry from highly customised deployments—provided those claims are verified and usable.

**Key Entry gaps:** CRM, sales, ecommerce, manufacturing, localisation breadth, app ecosystem, implementation partner coverage, upgrade-safe extension model and ease of onboarding.

**Initial disposition:** Important lower/mid-market competitor and a benchmark for modularity. Compare total implementation and customisation burden, not just licence price or feature count.

### 3.7 TechnologyOne

**Competitive position:** An important Australian benchmark, especially for government, education, health, community services, asset-intensive organisations and large public institutions. Its product catalogue includes financials, supply chain, enterprise asset management, payroll, HR, budgeting, performance planning and sector-specific solutions.

**Where TechnologyOne is stronger**
- Australian institutional and public-sector domain experience.
- Dedicated enterprise asset management, budgeting, HR/payroll and sector applications.
- Large-scale public-sector workflows and local procurement/regulatory context.

**Entry opportunity:** Entry's explicit module ownership and business-action lineage may provide a coherent foundation for traceable financial and operational controls, but this remains to be tested against TechnologyOne's governance, audit and sector functionality.

**Key Entry gaps:** public-sector fund accounting and budget controls, procurement, grants, property/rating, EAM, institutional HR/payroll, student/health/community verticals and large-scale SaaS operations.

**Initial disposition:** High priority only if Entry intends to target government, education, health, community or asset-intensive organisations. Otherwise use it as a local specialist benchmark rather than a general SMB competitor.

### 3.8 Epicor Kinetic

**Competitive position:** A specialist product-centric ERP with deep manufacturing orientation, especially discrete, make-to-order and industrial manufacturers.

**Where Epicor is stronger**
- Manufacturing planning, production control, bills of material, routings, shop-floor execution and industry-specific manufacturing workflows.
- Quality, engineering and production-costing depth.
- Manufacturing-oriented implementation experience and ecosystem.

**Entry opportunity:** Entry has Stock, Projects, Assets and Books foundations that can support operational costing and accounting integrity, but these are not substitutes for a full manufacturing execution and planning system.

**Key Entry gaps:** BOM/routings, MRP, finite scheduling, shop-floor data capture, quality management, engineering change control, production variance analysis and manufacturing traceability.

**Initial disposition:** Benchmark only against a declared manufacturing target segment. If manufacturing is in Entry's intended product boundary, this is a major capability programme, not a small feature gap.

### 3.9 Infor CloudSuite

**Competitive position:** Industry-specific ERP and operations suites, especially strong in manufacturing, distribution and selected verticals. Infor describes combinations of ERP, MES, WMS, PLM, CPQ and supply-chain capabilities for product-centric organisations.

**Where Infor is stronger**
- Micro-vertical manufacturing and operational depth.
- Production, quality, warehouse, logistics, maintenance and product lifecycle integration.
- Large multi-site/multi-company operations and industry-specific workflows.

**Entry opportunity:** A clear, controlled integration architecture could make Entry an effective financial and operational system for a narrower target market, but it cannot claim parity with Infor's industry suites on current evidence.

**Key Entry gaps:** MES, WMS, PLM, CPQ, quality, production planning, maintenance, advanced supply chain and industry-specific data models.

**Initial disposition:** Use as an advanced industry benchmark; do not target full parity unless Entry commits to a specific manufacturing vertical.

### 3.10 IFS Cloud

**Competitive position:** A specialist enterprise platform for asset-intensive industries, complex projects, manufacturing, field service and service management.

**Where IFS is stronger**
- Enterprise asset lifecycle and maintenance management.
- Field service and complex service operations.
- Project-centric industrial delivery and asset-intensive industry processes.
- Industrial planning, supply chain and operational execution.

**Entry opportunity:** Entry's fixed-asset accounting, Projects CIP and Leasing ROU integration are useful financial asset lifecycle foundations, but are categorically different from enterprise maintenance management and field service.

**Key Entry gaps:** work orders, preventive/predictive maintenance, asset reliability, field service, service contracts, technician scheduling, spare parts and complex project execution.

**Initial disposition:** A vertical benchmark for asset-intensive sectors, not a generic direct competitor.

### 3.11 Workday

**Competitive position:** A finance, HCM, planning and analytics platform with a different centre of gravity from a warehouse/manufacturing ERP. Its financial management product highlights accounting, accounting-centre transaction lineage, audit/internal controls, close/consolidation and global foundation.

**Where Workday is stronger**
- Global HCM and workforce management.
- Large-organisation financial management and planning.
- Finance process automation, consolidation, controls and enterprise reporting.
- Global enterprise cloud deployment and ecosystem.

**Entry opportunity:** Business Action Lineage is conceptually relevant to Workday's transaction-lineage proposition. Entry should compare actual evidence depth, source-to-journal navigation, permissions and reconciliation rather than assuming the similar terminology means equivalent functionality.

**Key Entry gaps:** global HCM, workforce planning, enterprise planning, large-scale consolidation, global finance operations and broad enterprise deployment.

**Initial disposition:** Finance/HCM benchmark; not a direct substitute for Entry's operational ERP scope.

### 3.12 Oracle Fusion Cloud ERP

**Competitive position:** Enterprise-grade global finance, procurement, project management, risk, EPM and analytics. It is a strategic ceiling benchmark for global organisations, not the closest mid-market competitor.

**Where Oracle Fusion is stronger**
- Global finance and consolidation.
- Procurement and supplier management.
- Enterprise performance management and planning.
- Risk, compliance, analytics, global tax and large-scale deployment.

**Entry opportunity:** A narrower, inspectable and controlled architecture may be easier to understand and operate for smaller organisations, but this must be supported by credible implementation, security, availability and total-cost evidence.

**Initial disposition:** Enterprise benchmark. Compare selected domains deeply rather than attempting to map every Fusion capability into Entry's roadmap.

## 4. Cross-market capability comparison

This is a strategic screening matrix, not a claim that every vendor feature has been tested or every Entry gap has been confirmed at source level.

| Capability family | Strong market benchmarks | Entry position at current baseline | Competitive assessment |
|---|---|---|---|
| Core GL, AP, AR and financial close | NetSuite, Sage Intacct, Microsoft, SAP, Oracle Fusion, Workday | Books substantial but registry partial/unverified; AP is verified, AR partial | Books assurance, close, consolidation, reporting and AR lifecycle need deeper proof |
| Multi-entity, intercompany and global consolidation | NetSuite OneWorld, Sage Intacct, Microsoft, SAP, Oracle Fusion, Workday | Not established as complete across Entry | Major gap to verify; likely important before international mid-market claims |
| Procurement and supplier lifecycle | NetSuite, Microsoft, MYOB Acumatica, Pronto, SAP, Oracle | Payables verified within scoped P2P lifecycle; broader sourcing/supplier networks not established | Entry's AP control depth is promising; procurement breadth remains a gap |
| Inventory and warehouse | Microsoft, MYOB Acumatica, Pronto, NetSuite, Odoo, Infor | Stock verified within declared scope; advanced WMS not established | Good inventory-control foundation; advanced warehouse orchestration and fulfilment need benchmarking |
| Manufacturing and production | Epicor, Infor, Sage X3, SAP, Microsoft, Pronto, MYOB Acumatica | No equivalent full manufacturing suite established | Major gap if manufacturing is a target market |
| Projects and WIP | NetSuite PSA, MYOB Acumatica, Microsoft, IFS, TechnologyOne | Projects verified within declared scope; CIP-to-Assets workflow verified | Strong controlled project-accounting foundation; resourcing/PSA/portfolio breadth remains |
| Fixed assets and capital projects | TechnologyOne, IFS, SAP, Oracle, Microsoft | Assets verified; CIP commissioning and Leasing ROU integration demonstrated | Stronger accounting lifecycle; not enterprise maintenance/EAM |
| Enterprise asset maintenance and field service | IFS, TechnologyOne, SAP, Infor | Not established | Major vertical gap for asset-intensive customers |
| Loans and specialist financial instruments | Specialist financial platforms; SAP/Oracle ecosystems | Loans verified in declared scope; Investments partial; hedge-instrument validation exists | Differentiated specialist domain, but do not infer bank-grade origination/risk/treasury breadth |
| Lease accounting | NetSuite, SAP, Oracle, specialist lease systems | Leases verified in declared scope; ROU sync to Assets | Good specialist capability; compare modification, disclosure, multi-book and global lease portfolio depth |
| Payroll, HR and workforce | Workday, MYOB Acumatica, TechnologyOne, Microsoft ecosystem, SAP | Payroll partial/unverified | Australian statutory payroll and full HCM remain important proof/gap areas |
| Tax and statutory reporting | Localised MYOB/Pronto/TechnologyOne products; global SAP/Oracle/Sage | Tax partial/unverified; IFRS/AASB conformance not established | Critical Australian product credibility gap; must not claim statutory or IFRS/AASB compliance |
| Audit provenance and business-action traceability | Workday, SAP, Oracle, mature financial platforms | Business Action Lineage 5/5 for tested mounted Payables/Stock workflows; not universal coverage | Potential architectural differentiator; extend evidence coverage across all domains |
| API, events and integration ecosystem | Microsoft, SAP BTP, Oracle, NetSuite, Infor, Odoo | Strong internal contracts, outbox/retry, route authority and lineage foundations | Internal architecture is promising; external connectors, marketplace and partner ecosystem lag |
| Analytics, planning and AI | Microsoft, SAP, Oracle, Workday, Sage, Infor | Reporting exists; enterprise planning/AI parity not established | Large opportunity and gap; define a narrow, trustworthy analytics roadmap |
| Deployment, scale, availability and partner network | All established cloud vendors | Not comparable from source audit alone | Must be assessed independently; engineering architecture does not prove SaaS operational maturity |

## 5. Australian market implications

For an Australian ERP, the competitive comparison must include local operational compliance and not just translated UI or tax codes. Key areas include:
- GST, BAS and tax adjustment workflows;
- PAYG withholding, STP reporting and superannuation;
- payroll awards, leave and employment-related rules where in scope;
- bank connectivity, payment files, reconciliation and local payment rails;
- local financial reporting, record retention and audit evidence;
- Australian data residency, privacy, security and service availability commitments;
- local implementation partners, support and migration capability.

MYOB Acumatica explicitly markets GST, BAS and STP localisation; Pronto Xi markets an Australian-supported integrated platform; TechnologyOne has deep Australian public-sector and asset/project-intensive positioning. These vendor statements are useful comparison inputs, but Entry must be assessed against the underlying workflow, current ATO requirements and independently verified outputs.

**Critical Entry qualification:** the existing IFRS/AASB conformance work remains a separate constraint. No competitor comparison should convert the existence of accounting functionality into a claim of IFRS/AASB compliance or Australian statutory-reporting certification.

## 6. Where Entry can plausibly compete

The strongest potential market proposition is not "a smaller SAP" or "another NetSuite". It is a controlled modular ERP with explicit business-domain ownership and traceable financial outcomes.

Potential differentiators to validate:
1. **Financial authority by design:** operational domains originate business facts; Books validates and owns ledger posting.
2. **Business Action Lineage:** trace a user-initiated action through module evidence, outbox delivery, Books acceptance and audit report, with access-tier filtering.
3. **Recoverable integration:** durable event delivery, idempotency, retries, replay and correction paths.
4. **Explicit module boundaries:** module identity, route authority, scoped permissions and event-schema registration.
5. **Specialist financial domains:** Loans, Leases, Investments and Projects alongside conventional AP, Stock and Assets.
6. **Inspectable engineering:** source-backed contracts, ADRs and executable tests can make controls more transparent than opaque customisations.

These are architectural strengths, not yet proven market advantages. Competitors also have mature workflow engines, audit trails, segregation of duties, event platforms and integration tooling. A comparative proof must test equivalent scenarios on each product.

## 7. Strategic gaps and disposition hypotheses

These are hypotheses for product strategy, not approved implementation issues.

| Capability / gap | Initial disposition hypothesis | Rationale |
|---|---|---|
| Stronger Books close, reconciliation, reporting, AR lifecycle | Native | Central to ERP financial authority and customer trust |
| Australian tax and payroll compliance | Native or certified partner, depending on legal/accounting scope | Essential for local market credibility; must be independently validated |
| Manufacturing execution, MRP, MES, PLM | Defer or partner unless a specific vertical is selected | Very large scope; specialist products have deep capability |
| Advanced WMS and transport management | Integrate/partner initially | Specialist depth and hardware/process ecosystems matter |
| CRM and ecommerce | Integrate initially; native only if target-market evidence supports it | Crowded specialist market; avoid diluting ERP control focus |
| Enterprise asset maintenance and field service | Partner/defer unless asset-intensive vertical is selected | Fixed-asset accounting is not EAM |
| Multi-entity, intercompany and multi-currency | Native where core financial integrity requires it | Foundational for growth and global financial consolidation |
| Analytics and planning | Native foundations plus integration | Focus on trusted finance/operational semantics, not generic BI feature parity |
| External connectors and partner ecosystem | Integrate/build platform capabilities incrementally | Internal event architecture needs supported external reach |

No implementation issues should be created from this table alone. Reconcile each candidate against #1329, #1330, #1224 and existing module issues, and require a product-scope decision before issue creation.

## 8. Recommended detailed assessment sequence

1. **MYOB Acumatica** — closest Australian-localised mid-market competitor; test payroll/tax, projects, distribution, manufacturing and local delivery.
2. **Microsoft Dynamics 365 Business Central** — broad mid-market comparator and ecosystem benchmark; separate base product from partner add-ons and Dynamics 365 Finance/SCM.
3. **Oracle NetSuite** — continue the current detailed review, particularly OneWorld, financial close, P2P, O2C, inventory and PSA.
4. **Pronto Xi** — Australian operational/industry benchmark, especially mining, distribution, manufacturing and payroll.
5. **Sage Intacct** — deep finance benchmark; keep separate from Sage X3.
6. **Odoo** — modularity, breadth, extensibility and SMB adoption benchmark.
7. **Sage X3 / Epicor / Infor** — product-centric manufacturing and distribution benchmarks.
8. **TechnologyOne / IFS** — Australian institutional and asset-intensive vertical benchmarks.
9. **Workday / Oracle Fusion** — selected finance, HCM, planning, global scale and enterprise control benchmarks.

For every detailed assessment, use the required capability-register fields in [README](README.md), cite official product and technical sources, identify separately licensed or partner-delivered functions, and map Entry coverage to exact source, test, issue and AC evidence. Do not assign numerical scores until the feature-level register has sufficient verified coverage.

## 9. Sources and evidence limitations

Principal market sources consulted for this screening:
- [ISG 2026 ERP Buyers Guides announcement](https://ir.isg-one.com/news-market-information/press-releases/news-details/2026/AI-Software-Connectivity-Enhance-ERP-Platforms-ISG-says/default.aspx) — broad vendor set and segmented ERP categories.
- [iStart A/NZ ERP Market Share guide 2025–26](https://istart.co.nz/wp-content/uploads/2026/08/2025-ERP-Buyers-Guide_Market-Share.pdf) — directional A/NZ installed-base context; figures are not audited market share.
- [Microsoft Dynamics 365 Business Central](https://www.microsoft.com/en-au/dynamics-365/products/business-central/) — official product scope.
- [MYOB Acumatica](https://www.myob.com/au/erp-software/products/myob-acumatica) — official ANZ product and localisation claims.
- [Pronto Xi](https://www.pronto.net/products/pronto-xi-erp/) — official product scope and Australian positioning.
- [Sage Intacct Australia](https://www.sage.com/en-au/sage-business-cloud/intacct/) and [Sage X3 Australia](https://www.sage.com/en-au/sage-business-cloud/sage-x3/) — distinct finance and product ERP families.
- [Infor ERP](https://www.infor.com/en-au/solutions/erp) and [Infor industrial manufacturing](https://www.infor.com/industries/industrial-manufacturing) — industry ERP, MES, WMS and PLM positioning.
- [Epicor Kinetic](https://www.epicor.com/en/products/enterprise-resource-planning-erp/epicor-kinetic/) — manufacturing product scope.
- [TechnologyOne](https://www.technology1.com/) — Australian public-sector, asset/project and corporate product families.
- [Workday Financial Management](https://www.workday.com/en-us/products/financial-management.html) — finance, close, controls, accounting-centre and global foundation positioning.
- [Australian ERP market overview](https://www.netsuite.com.au/portal/au/resource/articles/erp/australian-erp-market.shtml) — useful secondary/vendor-authored overview; not treated as independent product ranking.

**Limitations:** Vendor websites describe product capabilities and positioning, not necessarily the exact modules licensed, deployed or available in Australia for a particular customer. Independent reviews and implementation references should be added in the detailed assessments. This landscape does not inspect every vendor's APIs, tests, deployment controls or customer implementations. Entry feature-level mapping is a first-pass synthesis of the current shared audit; individual comparisons must be revalidated against exact source and test evidence before a capability is marked implemented or absent.

## 10. Change log

- 2 January 2027 — Initial market-wide landscape added after the SAP and NetSuite baselines; includes Australian mid-market, finance-led, manufacturing, asset-intensive and enterprise benchmarks.
