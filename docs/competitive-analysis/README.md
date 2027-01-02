# Entry Competitive Analysis

**Status:** Living research and product-strategy documentation  
**Owner:** Entry product and architecture  
**Scope:** Evidence-based comparisons between Entry and competing ERP/business-management platforms  
**First assessments:** SAP Business Suite; Oracle NetSuite

## Purpose

This section provides a consistent, evidence-based way to understand Entry's competitive position, identify material product gaps, distinguish deliberate product boundaries from missing capabilities, and inform product strategy.

It is not a commitment to reproduce every feature offered by another vendor. Competitor breadth, product packaging, deployment model, target market and ecosystem strategy differ materially. A capability may be best addressed by native Entry functionality, a supported integration, a partner product, or an explicit out-of-scope decision.

## Entry implementation baseline

- [Entry source-backed capability audit](entry-capability-audit.md) — canonical module inventory, source-backed workflows, representative tests, known limitations, cross-module evidence and existing issue ownership.
- [CPA curriculum capability crosswalk](cpa-capability-crosswalk.md) — preliminary course/topic-to-Entry issue mapping, candidate granular AC owners and explicit product-scope decisions. #1330 remains the authoritative completion gate.

## Assessments

- [SAP Business Suite](sap.md) — broad enterprise application portfolio, including Cloud ERP, finance, spend management, supply chain, HCM, customer experience, data, platform, AI and industry solutions.
- [Oracle NetSuite](oracle-netsuite.md) — unified cloud business-management suite spanning ERP/financials, global business management, CRM, commerce, professional services automation, inventory, procurement, supply chain and analytics.
- [ERP market landscape](market-landscape.md) — cross-market screening of major global and Australian ERP product families, including Microsoft, MYOB Acumatica, Pronto Xi, Sage, Odoo, TechnologyOne, Epicor, Infor, IFS, Workday and Oracle Fusion.

Each assessment is a dated snapshot. All competitor assessments must use the shared [Entry source-backed capability audit](entry-capability-audit.md) rather than repeating or inventing Entry implementation claims. Vendor portfolios, packaging, editions, regional availability and product names change; every review must identify its assessment date and source set.

## Comparison method

Every assessment must:

1. Define the competitor perimeter. Distinguish the core ERP from separately licensed applications, acquired products, partner extensions and broader vendor platforms.
2. Decompose vendor claims into business capabilities and end-to-end business processes. Compare outcomes and controls, not just product labels.
3. Map each capability to Entry's owning domain and platform service.
4. Verify Entry coverage against current source code, public/API contracts, specifications, migrations, tests and executable end-to-end workflows. Documentation or an open/closed issue alone is not proof of implementation.
5. Record the exact repository commit and assessment date so that the Entry baseline is reproducible.
6. Identify existing issues and roadmap ownership before proposing new work. A competitive comparison must not create duplicate work or bypass the existing capability reconciliation work.
7. Recommend a disposition: complete native capability, extend native capability, integrate, partner, defer, or explicitly exclude.
8. Separate observed facts, vendor claims, Entry evidence, analysis and product recommendations.

## Entry status vocabulary

| Status | Meaning |
|---|---|
| **Implemented — verified** | The capability works in the assessed scope and has current, relevant automated tests or other reproducible verification. |
| **Partially implemented** | A meaningful subset exists, but material workflow, control, integration, scale or verification gaps remain. |
| **Designed** | A specification, ADR, contract or approved design exists, but implementation is not established. |
| **Absent** | A bounded source and documentation review found no equivalent capability. This does not mean the capability is necessarily required. |
| **Different approach** | Entry addresses the same business outcome using a materially different product or architectural model. |
| **Unverified** | Evidence is insufficient, contradictory, stale or not yet inspected. |
| **Not applicable / out of scope** | The capability is intentionally outside the defined Entry product or target market; record the rationale. |

Do not collapse **designed**, **partially implemented** and **implemented — verified** into one maturity category. Module-level registry status must not be used as a substitute for feature-level status.

## Coverage and competitive significance

For each capability, assess:

- **Functional coverage:** business scenarios, variants and lifecycle depth.
- **Accounting and control integrity:** financial authority, posting, reconciliation, approvals, audit provenance, SoD and period controls.
- **Operational depth:** exceptions, reversals, retries, recovery, bulk processing and day-to-day usability.
- **Integration:** APIs, events, identity propagation, idempotency, observability and external systems.
- **Scale and organisational complexity:** entities, books, currencies, jurisdictions, locations, users, volumes and roles.
- **Deployment and ownership:** hosting, data custody, availability, upgrades, backup and restore.
- **User experience:** role-based workflows, onboarding, accessibility, learning curve and administration.
- **Ecosystem and extensibility:** partners, marketplace, implementation services, developer tools and industry solutions.
- **Commercial fit:** target organisation, total cost of ownership, licensing/implementation burden and operational skills required. Use sourced, comparable information; do not invent prices.

A capability's competitive importance is not determined solely by whether a vendor offers it. Weight it against Entry's target customers and product strategy.

## Required capability-register fields

Each comparison row should contain:

| Field | Required content |
|---|---|
| Competitor / product family | Vendor product and relevant package or edition |
| Capability / process | Specific business outcome or process step |
| Business importance | Why a target customer needs it |
| Competitor evidence | Official documentation or clearly identified secondary evidence |
| Entry domain | Books, operational module, Core/platform, integration, or none |
| Entry evidence | Source paths/symbols, API contract, spec/ADR and tests |
| Entry status | One of the defined status values |
| Coverage assessment | Equivalent, partial, materially different, or no equivalent |
| Gap / risk | Concrete missing workflow, control, scale or evidence |
| Existing ownership | Issue/AC/roadmap reference, or none found |
| Disposition | Native, integrate, partner, defer, exclude, or investigate |
| Priority rationale | Target-market impact, dependencies and strategic fit |

For a capability to be marked **Implemented — verified**, evidence should identify the relevant source and tests, and preferably demonstrate the complete business workflow including its accounting and control effects. A route existing is not proof of a completed business capability.

## Evidence hierarchy

### Competitor evidence

1. Official product documentation, release notes, product specifications and regional product pages.
2. Official technical documentation and supported API references.
3. Official product demonstrations and implementation documentation.
4. Independent analyst research and reputable implementation sources.
5. Customer reviews and community reports, clearly labelled as anecdotal.

Marketing statements are evidence of vendor positioning, not proof of a specific customer's deployed configuration or operational outcome.

### Entry evidence

1. Current executable source and migrations at the assessed commit.
2. Tests that exercise the actual behaviour, preferably integration/contract/browser tests.
3. OpenAPI/API contracts and event schemas.
4. Current specifications and ADRs.
5. Feature guides and roadmap issues, used as supporting context only.

Where sources conflict, record the conflict and classify the feature as **Unverified** until resolved.

## Product disposition principles

- **Native:** implement in Entry where it is central to the product's value, financial authority or cross-module integrity.
- **Integrate:** connect to a specialist provider where the capability is better supplied externally and a reliable contract can be maintained.
- **Partner:** rely on an ecosystem partner where native ownership would be disproportionate.
- **Defer:** retain a justified future option without implying current availability.
- **Exclude:** document why the capability is not relevant to Entry's target market or product promise.

Do not create implementation issues directly from vendor feature lists. First validate customer need, product boundary, ownership, dependency and duplication against existing Entry issues.

## Relationship to existing Entry capability work

This competitive-analysis programme complements, and must not duplicate, the existing capability reconciliation work:

- [#1330 — Cross-module capability-map reconciliation](https://github.com/chrissherlock/entry/issues/1330)
- [#1329 — Entry.Core platform capability reconciliation](https://github.com/chrissherlock/entry/issues/1329)
- [#1224 — Master execution sequencing](https://github.com/chrissherlock/entry/issues/1224)

The CPA curriculum capability map and these issues remain their own workstreams. Competitive analysis should link to their findings where relevant, not silently replace their scope or redefine their acceptance criteria.

## Maintenance

- Record an assessment date, repository commit, vendor sources and known limitations.
- Revisit major vendor portfolio changes and at least annually before product-strategy planning.
- Update Entry evidence when a material capability changes; do not let an old comparison imply current implementation.
- Keep the index concise and place detailed vendor-specific evidence in each assessment.
- Maintain a change log in each assessment.

## Current limitations

The initial SAP and NetSuite assessments are portfolio-level baselines, not completed feature-by-feature certification. Their Entry status classifications must remain provisional until the source, tests and workflows for each mapped capability are inspected. In particular, older feature guides and module specifications may describe intended functionality that has since changed; the repository's current implementation and tests take precedence.


## Latest Entry evidence refresh

The shared Entry capability audit and SAP assessment are refreshed against the source baseline `aef5bf39460584fbeadbb848538e4691efc0c142` (2 January 2027). The refresh incorporates the verified Payables, Projects, Assets and Leasing lifecycle work, Projects→Assets CIP and Leasing→Assets ROU integrations, and the mounted Business Action Lineage proof merged in #1408 (closing #1127 at 5/5). The CPA crosswalk remains a preliminary mapping and is not promoted to a completed row-level reconciliation.
