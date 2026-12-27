# Australian jurisdiction profile — legal forms and arrangements

**Status:** Draft evidence profile for #627 AC-02.2; not yet project-owner accepted or normative.  
**Profile key:** `AU` (proposed stable jurisdiction key; not an implementation identifier).  
**Coverage:** Commonwealth baseline with an explicitly partial New South Wales overlay. This is not a complete Australia-wide state/territory catalogue.  
**Evidence reviewed:** 2026-12-27.  
**Decision rule:** A positive classification is limited to the exact legal form, statutory regime, jurisdiction and effective period supported by the cited authority. A business/tax/registry “entity” label is not, by itself, a conclusion about separate legal personality.

## 1. Profile boundary

Australia is the first evidence set, but “Australia” is not one undifferentiated source for every legal form. Commonwealth legislation governs companies registered under the *Corporations Act 2001* (Cth), business names and several tax/registry concepts. Partnerships, incorporated associations, co-operatives, statutory bodies and other forms may depend on State/Territory legislation or a special Commonwealth regime.

This draft therefore defines:
- a Commonwealth baseline where a Commonwealth source directly establishes the treatment;
- a New South Wales overlay only where a NSW statute has been reviewed;
- explicit unresolved/unsupported outcomes for unreviewed State/Territory variants, special statutory forms and instrument-dependent cases.

The proposed profile must not resolve a person's jurisdiction from address, currency, tax preset, language, identifier prefix, user location or caller selection. Profile resolution must be explicit and evidence-backed.

## 2. Classification vocabulary

| Classification | Meaning |
|---|---|
| `SEPARATE_LEGAL_PERSON` | The cited law establishes a body corporate or other separate legal person for this exact form. |
| `NOT_SEPARATE_LEGAL_PERSON` | The cited authority establishes that the arrangement/name/business is not a separate legal person; identify the legal person who acts/holds rights where relevant. |
| `CONDITIONAL_OR_LIMITED` | The outcome depends on an exact subtype, statute, registration, instrument, capacity or other stated fact. |
| `UNRESOLVED_OR_UNSUPPORTED` | The evidence set does not support a positive conclusion for the requested form or jurisdiction. |

These are profile semantics, not a universal legal taxonomy. Accounting/reporting-entity treatment is recorded separately from legal personality.

## 3. Australian scenario matrix

| Scenario / profile code (provisional) | Legal-personality treatment | Accounting/reporting boundary | Evidence and limitation |
|---|---|---|---|
| Sole trader / individual carrying on business | **NOT_SEPARATE_LEGAL_PERSON** — the individual is the legal person; the business is not a separate legal entity from its owner. | The individual is the legal subject. A business name and ABN may identify the business activity/registration, but do not create a second legal person. An accounting entity may be represented separately only as a governed accounting concept, not as a claim of separate personality. | ASIC states that a sole trader is a person, not a company, and that the business is not separate from its owner. ASIC's ABN/ACN guidance distinguishes an ABN (used for different business forms) from an ACN (issued to a company). [S1][S2] |
| Ordinary partnership (general partnership) | **NOT_SEPARATE_LEGAL_PERSON** as the default ordinary partnership classification, subject to exact statutory subtype and governing law. Do not extend this result to incorporated limited partnerships or foreign partnerships without checking their constituting law. | Preserve the partnership arrangement/business relationship and each partner as separate typed subjects/capacities. Do not collapse the partners into a fictitious body corporate. Any tax/ABN treatment as an “entity” is purpose-specific and is not a general personality rule. | ASIC's national business-structure guidance says partnerships are not companies; its small-business guidance describes the ordinary partnership structure. NSW *Partnership Act 1892* separately defines incorporated limited partnerships and expressly gives those forms separate legal personality, confirming that “partnership” requires subtype discrimination. [S1][S3][S4] |
| Incorporated limited partnership (NSW overlay) | **SEPARATE_LEGAL_PERSON** — an incorporated limited partnership formed under Part 3 of the NSW *Partnership Act 1892* is a body corporate with personality separate from its partners. | The incorporated limited partnership is the legal person; general and limited partners remain distinct participant/capacity subjects. Do not treat this as the rule for an ordinary partnership or every limited partnership. | NSW *Partnership Act 1892*, s 53(1), expressly establishes separate legal personality. This is a NSW-specific statutory subtype in this evidence set. [S4] |
| Trust / trust estate | **NOT_SEPARATE_LEGAL_PERSON** under general trust law. A trust is a relationship/obligation concerning property, not a legal person; the trustee is the legal person who holds property and incurs legal obligations in the trustee capacity. | Preserve the trust arrangement separately from the trustee person and beneficiaries. For GST/ABN/tax purposes, legislation may treat the trust as an “entity” and the trustee in that capacity as its representative/statutory entity. That statutory tax/administrative treatment must not be promoted into general legal personality. | ATO guidance updated 11 Dec 2026 states that a trust is a relationship, not a legal entity, and that the trustee may be an individual or company. ATO MT 2006/1 explains the general-law distinction and the purpose-specific statutory treatment of a trustee as the trust entity for GST/ABN purposes; it is an ATO ruling and its stated statutory context must be retained. [S5][S6] |
| Company registered under the *Corporations Act 2001* (Cth) | **SEPARATE_LEGAL_PERSON** — the company comes into existence as a body corporate on registration (s 119). | The registered company is the legal person and owns its own rights, property and obligations. Members, directors and agents are distinct subjects/capacities. Proprietary/public and member-liability subtypes do not remove the company's separate personality. | *Corporations Act 2001* (Cth), s 119; ASIC company-type guidance. Use the actual registration record, company type, ACN and status as evidence; a company name alone is insufficient. [S7][S8] |
| Foreign company registered to carry on business in Australia | **SEPARATE_LEGAL_PERSON** by reference to the foreign company constituted under its home law; Australian ASIC registration/ARBN is a local registration relationship, not incorporation of a new Australian company. The foreign law's personality and capacity must be established from its own authoritative source. | Model the foreign company as the legal person and the Australian registered branch/establishment as a jurisdiction-qualified relationship/establishment. A separately incorporated Australian subsidiary is a different legal person. | ASIC says a company registered outside Australia is a foreign company, must register with ASIC to conduct business in Australia, and receives an ARBN. ASIC distinguishes a locally incorporated subsidiary. This source does not decide the foreign company's home-law personality; that remains a required source dependency. [S9] |
| Incorporated association — NSW overlay | **SEPARATE_LEGAL_PERSON** — an association registered under the NSW *Associations Incorporation Act 2009* becomes a body corporate on registration (s 8); continuity rules apply to former registrable corporations (s 9). | The incorporated association is the legal person. Members, committee members and officeholders are separate subjects/capacities; the association's constitution and statute govern authority. | NSW *Associations Incorporation Act 2009*, ss 8–9. This result is only for the NSW statutory form reviewed here; do not apply it to an unincorporated association or an association formed under another State/Territory statute without checking that statute. [S10] |
| Unincorporated association / body of persons | **UNRESOLVED_OR_UNSUPPORTED** as a universal Australian classification. Legal capacity, ability to hold property, sue/be sued and statutory treatment depend on the exact form, governing law and possibly the association's rules. | Keep the association/arrangement distinct from members and any trustees/officeholders; do not create a legal-person record or infer member authority until the governing regime is established. | The Commonwealth *Business Names Registration Act 2011* includes unincorporated associations and trusts in a purpose-specific “entity” definition. That definition expressly spans legal persons and groups/other things treated as having a separate identity for that Act; it is not a universal legal-personality test. State/Territory law must be reviewed. [S11] |
| Business name / trading name | **NOT_SEPARATE_LEGAL_PERSON** — a name identifies the person/entity carrying on the business; registration of a business name does not incorporate a new person. Historical “trading name” records are not equivalent to current business-name registration. | Store as a name/identifier relationship to the underlying legal person or arrangement, with effective dates and provenance. Never create a new accounting entity or ledger owner solely because a name is registered or used. | ASIC distinguishes business names, company names and trading names, and states that a trading name is an unregistered historical name category. The *Business Names Registration Act 2011* defines “entity” broadly for that Act only. [S11][S12] |
| Branch / establishment of an Australian company | **NOT_SEPARATE_LEGAL_PERSON** absent a distinct statutory incorporation or other legal-person source: a branch is an establishment of the company, not a new company merely because it has a separate address or operational identity. | Represent as an establishment/branch relationship to the company. Separate books or operational units do not create a new legal person or override #623's accounting-entity rules. | The Corporations Act company is the body corporate created by registration; a branch is not itself a company registration under s 119. No separate branch-incorporation mechanism is established by the sources reviewed. Positive treatment for a special statutory branch form remains unsupported. [S7] |
| Branch / establishment of a foreign company | **CONDITIONAL_OR_LIMITED** — model the foreign company as the legal person only after its home-law personality is evidenced; ASIC foreign-company registration is a local registration, not proof of a separate Australian subsidiary. | Branch/establishment is a relationship to the foreign legal person. A separately incorporated Australian subsidiary must be modelled as a distinct company. | Corporations Act ss 601CD–601CE require registration of a foreign company and require its application to include a current certificate of incorporation/registration from its place of origin. ASIC guidance confirms the ARBN and distinguishes a separately incorporated Australian subsidiary. The home-law personality and exact foreign legal form still require source evidence. [S9][S13] |

## 4. Critical non-equivalence: legal person, statutory “entity” and accounting entity

The word “entity” is context-sensitive in Australian legislation. The *Business Names Registration Act 2011* includes individuals, bodies corporate, partnerships, unincorporated associations, trusts and superannuation funds in its definition for that Act. Its note explains that the term spans legal persons as well as groups and other things treated as having a separate identity for that Act. Its trustee-capacity rule is also purpose-specific.

Similarly, GST/ABN legislation can treat a trust as an entity for tax administration while general law does not treat the trust itself as a legal person. The trustee is the legal person who acts in that capacity. Therefore:
- never map a tax/ABN “entity” flag directly to `SEPARATE_LEGAL_PERSON`;
- preserve the arrangement and the acting legal person as separate typed concepts;
- represent a trustee's capacity as a relationship/capacity, not as a second natural/legal person;
- do not equate an accounting/reporting entity with a legal person without a separately evidenced accounting basis;
- do not infer #623's authoritative Books accounting-entity owner from this profile.

## 5. Authority and evidence register

| Ref | Authority / source | Relevant proposition | Source class and limitations |
|---|---|---|---|
| S1 | ASIC, “Sole trader? Partnership? Company? Trust?” — https://www.asic.gov.au/for-business-and-companies/business-basics/sole-trader-partnership-company-trust | Sole trader business is not separate from owner; partnerships are not companies; companies are separate legal entities; trust structure uses trustee. | Official regulator guidance; useful national summary, not a substitute for exact statute or unusual subtype review. |
| S2 | ASIC, “Australian Company Number (ACN)” — https://www.asic.gov.au/for-business-and-companies/companies/register-a-company/australian-company-number-acn | ACN identifies companies; ABN is used for different business forms including sole traders and partnerships. | Official regulator guidance; identifier distinction only, not proof of identity/personality by syntax. |
| S3 | ASIC, “Business structure” — https://www.asic.gov.au/glossary/business-structure | Sole trader's business is not separate from owner; ordinary partnership structure described; company is separate. | Official regulator glossary; high-level summary. |
| S4 | NSW *Partnership Act 1892* — https://legislation.nsw.gov.au/view/whole/pdf/inforce/2024-08-01/act-1892-012 | Part 3 definitions and s 53(1): NSW incorporated limited partnership is a separate body corporate/legal person. | Primary NSW legislation. Reviewed version is current from 13 Jan 2023; verify current in-force text and amendments before operational use. |
| S5 | ATO, “Trusts, trustees and beneficiaries” — https://www.ato.gov.au/General/Trusts/Trustees-and-beneficiaries/ | Trust is a relationship, not a legal entity; trustee holds property and may be an individual or company. | Official tax-authority explanatory guidance, updated 11 Dec 2026; general-law explanation, not a substitute for trust deed or State/Territory law. |
| S6 | ATO MT 2006/1 — https://www.ato.gov.au/law/view/document?DocID=MXR%2FMT20061%2FNAT%2FATO%2F00001 | Trust not a legal person under general law; GST Act treats trust as an entity and trustee in that capacity as the legal person for relevant rights/obligations. | ATO public ruling; purpose-specific tax interpretation. Do not generalise beyond its statutory context. |
| S7 | *Corporations Act 2001* (Cth), s 119 — https://www.legislation.gov.au/C2004A00818/2026-12-04/2026-12-04/text/original/epub/OEBPS/document_1/document_1.html | A company comes into existence as a body corporate on registration. | Primary Commonwealth legislation; exact current compilation and applicable company subtype must be checked at decision time. |
| S8 | ASIC, “Company types” — https://www.asic.gov.au/for-business-and-companies/companies/company-building-blocks/company-types | Company types under Corporations Act; company is separate legal entity; proprietary/public and liability subtypes. | Official regulator guidance; subtype selection and current register status still require authoritative records. |
| S9 | ASIC, “Register a foreign company in Australia” — https://www.asic.gov.au/for-business-and-companies/foreign-companies/register-a-foreign-company-in-australia | Foreign company is registered outside Australia; ASIC registration and ARBN required to conduct business in Australia; subsidiary is a separate Australian incorporation route. | Official regulator guidance; does not establish foreign home-law personality or every local registration exception. |
| S13 | *Corporations Act 2001* (Cth), ss 601CD–601CE — https://www.legislation.gov.au/C2004A00818/2026-12-04/2026-12-04/text/original/epub/OEBPS/document_3/document_3.html | Foreign company registration is a registration of a company already incorporated/registered in its place of origin; the application requires evidence of that home registration. | Primary Commonwealth legislation; current compilation identified as Compilation No. 150 (4 Dec 2026). The foreign law still determines the entity's home-law personality. |
| S14 | NSW *Partnership Act 1892*, ss 5–6, 17, 25–26 and 32–38 — https://legislation.nsw.gov.au/view/whole/pdf/inforce/2025-09-04/act-1892-012 | Distinguishes ordinary-partner and general-partner agency; identifies acts by authorised persons that bind a firm; and provides separate incoming/outgoing partner, retirement, expulsion, dissolution and winding-up authority rules. | Primary NSW legislation. The cited version is the in-force consolidation reviewed for this draft; apply only to the relevant NSW partnership subtype and effective period. Incorporated limited partnerships have distinct provisions and exclusions. |
| S15 | *Corporations Act 2001* (Cth), ss 126, 135, 141, 198A–198D — https://www.legislation.gov.au/C2004A00818/2026-09-19/2026-09-19/text/original/epub/OEBPS/document_1/document_1.html | Separates company agency (s 126), replaceable rules for director powers and managing-director powers (ss 198A and 198C), and board delegation subject to the constitution (s 198D). | Primary Commonwealth legislation, Compilation No. 149, 19 Sep 2026. Section 198D is not listed as a replaceable rule in s 141; company constitution and any applicable special regime must be checked. |
| S16 | *Corporations Act 2001* (Cth), ss 135, 141, 201G–201H, 203A, 203C–203D — https://www.legislation.gov.au/C2004A00818/2026-09-19/2026-09-19/text/original/epub/OEBPS/document_1/document_1.html; ASIC, “The replaceable rules for company governance” — https://www.asic.gov.au/for-business-and-companies/companies/register-a-company/the-replaceable-rules-for-company-governance | Distinguishes replaceable-rule director appointment, resignation and proprietary-company removal from the separate public-company removal regime. | Primary Commonwealth legislation plus official ASIC explanation. The replaceable rules may be displaced or modified by a constitution; special statutory rules and company type must be checked. |
| S10 | NSW *Associations Incorporation Act 2009*, ss 8–9 — https://legislation.nsw.gov.au/view/whole/pdf/inforce/2025-06-09/act-2009-007 | NSW association becomes a body corporate on registration; continuity for specified former registrable corporations. | Primary NSW legislation; not generalised to other States/Territories or unincorporated associations. |
| S11 | *Business Names Registration Act 2011* (Cth), s 5 — https://www.legislation.gov.au/C2011A00126/2024-10-14/2024-10-14/text/original/epub/OEBPS/document_1/document_1.html | Broad “entity” definition for business-name legislation includes individuals, bodies corporate, partnerships, unincorporated associations, trusts and superannuation funds; purpose-specific capacity treatment. | Primary Commonwealth legislation; statutory “entity” scope is not a general legal-personality classification. |
| S12 | ASIC, “Trading names are not registered business names” — https://www.asic.gov.au/for-business-and-companies/business-basics/trading-names-are-not-registered-business-names | Business, company and trading names differ; historical trading name is unregistered category; business name identifies the name under which a business operates. | Official regulator guidance; name registration does not create a legal person. |

## 6. Unsupported and deferred Australian cases

The following must remain `UNRESOLVED_OR_UNSUPPORTED` or `CONDITIONAL_OR_LIMITED` until the exact legal form and authority are researched:
- ordinary partnership rules and statutory partnership variants in every State/Territory, beyond the national ASIC summary and the NSW incorporated-limited-partnership exception reviewed here;
- limited partnerships and incorporated limited partnerships in States/Territories other than the NSW example;
- incorporated associations in each State/Territory other than the NSW statutory example;
- unincorporated associations, clubs, societies and bodies whose capacity depends on statute, constitution, trustees or procedural rules;
- co-operatives, Aboriginal and Torres Strait Islander corporations under the CATSI Act, corporations sole, statutory authorities, local government bodies and other special statutory corporations;
- foreign partnerships and other foreign legal arrangements, including whether the home law gives separate personality;
- trusts whose deed, governing law, trustee succession, multiple-trustee rules, charitable/superannuation status or statutory regime affects representation and accounting/tax treatment;
- branches/establishments where a special statute, licensing regime or foreign law changes the ordinary relationship;
- any legal-form or authority conclusion whose source has been amended, repealed, withdrawn or not checked for the relevant effective date.

A source listing a form as an “entity” for tax, business-name, GST, licensing or reporting purposes does not resolve these cases.

## 7. Profile decision requirements

Before any row becomes a supported production profile decision, record:
1. exact jurisdiction and statutory regime (including State/Territory where relevant);
2. stable profile/legal-form reference and immutable profile version;
3. source authority, pinpoint provision/guidance, source status and retrieved version/date;
4. legal-effective interval separately from publication and recorded time;
5. classification outcome and the precise proposition the source supports;
6. conditions, exceptions, subtype and facts required to apply the outcome;
7. legal person, arrangement, accounting/reporting entity and branch/name treatment separately;
8. reviewer/owner decision provenance and any required legal review;
9. unresolved dependencies and reassessment trigger.

This document is an evidence-backed draft for owner review, not legal advice, a complete legal opinion, a deployed catalogue or authorisation to implement schema/API changes, store identifiers, assign ledgers, migrate data or inspect production records.

## 8. AC-02.2 review status

**Proposed result:** A bounded Australian baseline is now evidenced for sole traders, ordinary partnerships (with subtype caveat), trusts, Corporations Act companies, NSW incorporated limited partnerships, NSW incorporated associations, business/trading names and ASIC-registered foreign companies. The profile deliberately leaves unreviewed State/Territory variants, unincorporated associations, special statutory bodies and foreign-law personality unsupported.

**Not yet VERIFIED:** #627 AC-02.2 requires project-owner review of jurisdiction-specific conclusions. This draft is submitted for explicit owner validation; no acceptance is inferred from publication of the draft. AC-02.3 capacity/authority relationship rules and AC-03 integration remain separate gates.


## 9. Effective-dated capacity and authority relationship contract — AC-02.3 draft

**Status:** Draft interface and lifecycle contract. It is not a verified legal-authority catalogue. Jurisdiction-specific authority conclusions require the exact profile, form, instrument and source. The evidence/decision lifecycle and access controls remain dependent on #630.

### 9.1 Relationship model

A capacity or authority relationship is a sourced assertion that a person or body may act for, participate in, hold office in, administer, represent or succeed another subject for a defined purpose. It is not itself a legal person, accounting entity, party role or general permission.

Every relationship must identify:

| Attribute | Required meaning |
|---|---|
| `relationship_ref` | Stable opaque identity for this relationship assertion; never derived from a person's name, role label or identifier. |
| `relationship_type_ref` + version | Profile-qualified type, e.g. `TRUSTEE_OF`, `PARTNER_OF`, `DIRECTOR_OF`, `AGENT_FOR`, `ATTORNEY_FOR`, `OFFICEHOLDER_OF`, `BRANCH_OF`, `SUCCESSOR_TO`. Exact allowed types and legal meaning are owned by the applicable profile. |
| `holder_subject_ref` | The person/body holding the capacity or authority. This is not necessarily the legal person represented. |
| `represented_subject_ref` | The legal person, arrangement or other subject for which the capacity is asserted. Do not substitute the accounting entity or ledger owner unless separately evidenced. |
| `capacity_ref` | Exact capacity/office/participant status, including subtype where the law distinguishes general partner, limited partner, trustee, director, alternate director, attorney or other office. |
| `authority_scope` | Purpose, acts, assets, instruments, territory, counterparty class, monetary/transaction limits and any joint-signature/consent requirements, as applicable. Unknown scope is not unlimited scope. |
| `authority_basis_ref` | Typed basis: statute, trust deed, partnership agreement, constitution, resolution, appointment instrument, power of attorney, court/tribunal order, delegation or other recognised basis. |
| `jurisdiction_profile_ref` + `profile_version` | Exact jurisdiction and immutable profile version governing interpretation. |
| `authority_ref` + version | Source authority/issuer and version, including its competence and scope. A document issuer is not automatically the legal authority. |
| `claim_ref`, `evidence_ref`, `verification_decision_ref` | Separate #630-owned claim/evidence/decision references. A relationship assertion or uploaded instrument does not verify itself. |
| `valid_from`, `valid_to` | Legal-effective interval. `valid_to` is exclusive; null means no known end, not proof of indefinite authority. |
| `recorded_at`, `recorded_by` | System-recording time and attributable actor, separate from legal-effective time. |
| `lifecycle_state` | Profile-governed state for proposed, evidenced, verified-for-scope, disputed, suspended, expired, revoked, superseded or corrected assertions. State transitions require #630 decision/provenance semantics. |
| `supersedes_ref` / `correction_ref` | Append-only link to prior assertions; never overwrite a past relationship or its evidence. |

The schema above is a conceptual contract, not an approved database shape. The #630 decision must bind to the exact claim version, evidence set, profile/authority/channel and verifier-eligibility versions. #629 remains owner of identifier assignments and their protected values. The holder/represented-subject distinction must remain compatible with #628 and must not reinterpret `HAS_REGISTRATION_IDENTIFIER` or its identifier assignment as another claim subject.

### 9.2 Relationship types and cardinality rules

| Relationship | Direction and subject boundary | Cardinality / scope rule | Required basis and evidence |
|---|---|---|---|
| `TRUSTEE_OF` | Trustee person/body → trust arrangement. Trust remains distinct from trustee; multiple trustees and changes of trustee are possible. | Do not impose one trustee or one natural-person trustee. Joint/several powers, delegation, appointment/removal, vesting and successor trustee rules are instrument- and law-dependent. No authority is inferred from the mere fact of being listed as a beneficiary, settlor or contact. | Trust deed and variations, appointment/retirement/vesting instruments, court orders or applicable statute; #630 decision tied to the exact instrument and relevant clauses. |
| `PARTNER_OF` | Partner person/body → partnership arrangement (or statutory partnership body where the profile establishes one). | Multiple partners are expected; role subtype matters. Ordinary partners, general partners and limited partners must not share one undifferentiated authority rule. Admission, retirement, expulsion, death and dissolution have separate effective events. | Partnership agreement and amendments, admission/retirement/expulsion records, statutory register/filing where relevant, and jurisdiction-specific partnership law. |
| `DIRECTOR_OF` | Individual → registered company. Director office is distinct from shareholder/member status and from delegated agency. | Company may have one or more directors subject to law/constitution. Appointment, confirmation, resignation, removal, disqualification, alternate appointment and cessation are distinct events. Do not infer current office from a stale register snapshot or a company contact role. | Corporations Act and applicable replaceable rules/constitution; board/member resolutions, written consent, resignation/removal records and current authoritative register evidence. |
| `AGENT_FOR` / `DELEGATE_OF` | Person/body → principal legal person or arrangement acting through an authorised holder. | Scope is limited by the actual express/implied authority, delegation instrument, office and relevant law. Authority can be transaction-, purpose-, asset-, territory- or time-limited; delegation does not automatically transfer the principal's legal personality or all powers. | Written delegation, contract, resolution, conduct/circumstances where implied authority is legally supportable, and any statutory limits. |
| `ATTORNEY_FOR` | Attorney → donor/principal under a power of attorney. | Scope, commencement, conditions, duration, revocation, execution formalities and capacity requirements depend on the applicable State/Territory law and instrument. No Australia-wide power-of-attorney rule is asserted by this profile. | Executed power of attorney, applicable State/Territory statute, registration/filing if required, activation evidence and revocation/termination evidence. |
| `OFFICEHOLDER_OF` | Individual → incorporated association or other body. | Distinguish committee/member/officer title from the actual statutory or constitutional power to bind the body. Appointment and authority may differ. | Governing incorporation statute, constitution/rules, appointment/election record, resolution and delegation instrument. |
| `BRANCH_OF` / `ESTABLISHMENT_OF` | Establishment → company or foreign legal person. | A branch is not a separate person merely by having local operations, address, registration or staff. Local registration and local authorised agent are separate relationships. | Home-law company record, ASIC foreign-company registration where applicable, local agent appointment and relevant statute. |
| `SUCCESSOR_TO` | Successor subject → predecessor subject/office/arrangement. | Does not imply universal transfer of all rights, liabilities, authority, contracts, evidence or historical accounting attribution. Effects are limited to the law/instrument and specific assets/obligations. | Merger/vesting/transfer instrument, statute, court order, deed, appointment/vesting evidence and separately assessed scope. |

### 9.3 Australian authority examples supported by reviewed sources

These examples are intentionally bounded; they do not establish a complete national authority catalogue.

- **NSW ordinary partnerships:** *Partnership Act 1892* (NSW) s 5 treats each partner in an ordinary partnership as agent of the firm and other partners for partnership business, and addresses the usual-course-of-business rule and exceptions. Section 6 separately addresses acts/instruments by a person authorised to bind the firm. This statutory authority rule must not be applied to every partnership subtype or other State/Territory without checking the relevant law. The Act also contains distinct rules for general partners of limited/incorporated limited partnerships. [S14]
- **NSW partnership lifecycle:** the same Act contains separate provisions for incoming/outgoing partners, retirement, expulsion, dissolution and continuing authority for winding-up (including ss 17, 25–26 and 32–38). A single mutable `is_partner` flag cannot represent these legally distinct effective events. [S14]
- **Corporations Act companies:** the *Corporations Act 2001* (Cth) s 198A is a replaceable rule under which the business is managed by or under the direction of directors; s 198C is the replaceable rule for conferring powers on a managing director; s 198D separately permits board delegation unless the constitution provides otherwise. Section 126 permits an individual to exercise company contract/document powers with express or implied company authority. These provisions have different legal status and must not be collapsed into one generic director-authority rule. Director office, board authority, managing-director powers, delegated authority and agency are separate relationship concepts. [S15]
- **Company director appointment/cessation:** ss 201G–201H are replaceable-rule appointment pathways; s 203A is a replaceable-rule resignation pathway; s 203C is a replaceable-rule member-removal pathway for proprietary companies; and s 203D separately governs member removal of public-company directors. Company type, statutory exceptions, constitution and actual appointment/cessation events must be checked. ASIC's guidance confirms that replaceable rules may be displaced or modified by a company's constitution and that special rules apply to a proprietary company whose sole director is also sole shareholder. Store the governing rule and actual event evidence, not just a generic director role. [S16]
- **Trustee authority:** no general Australia-wide trustee authority scope is inferred. The trust deed, applicable State/Territory trust law, court orders and the actual trustee appointment/retirement/vesting chain must be reviewed for the trust in question. ATO tax guidance is not an authority to determine all private-law powers of a trustee.
- **Power of attorney:** no national rule is asserted. The applicable State/Territory law and the instrument govern execution, commencement, scope, conditions and revocation; an attorney's authority is not equivalent to the donor's legal identity or an unlimited agency.

### 9.4 Effective-time and immutable lifecycle invariants

1. Keep **legal-effective time** (`valid_from`/`valid_to`) separate from **recorded time** (`recorded_at`), evidence acquisition time, decision time and source publication/compilation time.
2. Intervals are half-open `[valid_from, valid_to)`. A correction to a historical effective date creates a new assertion and decision linked to the superseded assertion; it does not erase the prior recorded belief or prior verification.
3. A future appointment may be recorded as proposed/conditional but cannot be relied on before its legal commencement conditions are met.
4. Expiry, resignation, removal, revocation, death, incapacity, disqualification, dissolution or replacement must be represented as typed events with their own source, effective time, recorded time and scope. Do not assume every event terminates every other capacity held by the same person.
5. Revocation/termination affects future reliance only to the extent established by the governing law/instrument. Historical acts and prior decisions remain reproducible; their legal effect is not retroactively adjudicated by a profile update.
6. Where joint action, quorum, countersignature, consent, notice, registration, filing or court approval is required, represent the condition explicitly. A single person's active relationship must not satisfy a multi-person authority condition by itself.
7. Conflicting, disputed, missing, expired or unverifiable authority evidence fails closed for new reliance. Preserve the conflict and its evidence; do not resolve it by choosing the latest timestamp or the most privileged role.
8. Succession, merger, trustee replacement, partner retirement or officeholder change does not automatically transfer all prior authority, identifier assignments, claims, evidence or accounting/ledger ownership. Each transfer requires a source-backed typed transition and separate owner-domain decision.
9. Current authority is a query over the exact subject, capacity, scope, effective time, profile version, governing instrument and current #630 decision. It is not a timeless property on the party/person record.
10. No commercial Core role, login permission, tenant administrator role, payment-rail verification, name match, registry identifier or uploaded document hash proves legal capacity or authority.

### 9.5 AC-02.3 verification boundary and remaining dependencies

The relationship types, subject direction, scope attributes, effective/recorded time distinction, append-only correction semantics and prohibited inferences are drafted here and align with #628's verified AC-03.2 relationship matrix.

**AC-02.3 is not yet VERIFIED.** Remaining evidence/owner work:
- #630 must complete its detailed claim/evidence/decision lifecycle and access/redaction/retention controls, then confirm that each relationship decision can bind to exact versions and evidence without rewriting history.
- #627 must validate the Australian partnership/company examples and the intentionally unresolved trust/power-of-attorney/State-Territory cases; AC-02.2 owner review remains open.
- The applicable jurisdiction profile must identify source authority competence, permitted verification channel and verifier eligibility for each relationship type.
- #628 immediate-parent acceptance of its AC-03 package remains pending #627's jurisdiction-specific disposition.
- #623 integrated acceptance remains a separate downstream gate.

No implementation, authority check against a real person, registry lookup, document/payload inspection, identifier storage, schema/API change, ledger assignment, migration or production-data operation is authorised by this draft.
