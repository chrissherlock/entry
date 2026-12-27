# Registration identifier and protected-value contract

**Status:** Design contract — 14/14 granular gates VERIFIED; exact #627 profile/authority/channel/verifier bindings are merged and AC-02.1.4 is verified. #627 explicitly accepted the complete #629 identifier/assignment/sensitivity/protected-value contract in [immediate-parent acceptance comment 8115682187](https://github.com/chrissherlock/entry/issues/627#issuecomment-8115682187). No candidate type or protected-value feature is enabled or authorised.
**Owner:** #629 — registration-identifier sensitivity, permitted types and verification rules.
**Last reviewed:** 2026-12-27.
**Scope:** Australian national and State/Territory examples evidenced below. The catalogue is a bounded candidate inventory, not a blanket allow-list.

## 1. Purpose and ownership

This contract defines registration-identifier types, assignments, sensitivity, uniqueness, normalization, syntax validation, protected-value handling and legacy disposition.

The project owner accepted the v1 separation in [#629 decision proposal](https://github.com/chrissherlock/entry/issues/629#issuecomment-8112899961) and [acceptance](https://github.com/chrissherlock/entry/issues/629#issuecomment-8113402172):

1. An immutable, versioned identifier-type definition is separate from an identifier assignment.
2. An assignment is separate from the protected value.
3. Consumers use a server-generated opaque immutable `identifier_assignment_ref`, with exact `identifier_type_ref` and version context.
4. Raw values and reusable comparison/token material stay behind a separately authorised protected-value boundary. They do not appear in ordinary party/entity/claim/registry projections, events, logs or generic audit records.
5. Syntax/normalisation, issuer/authority validation, observed uniqueness/collision, assignment lifecycle and legal-identity verification are separate outcomes.
6. A type's jurisdiction, sensitivity, purpose, permitted consumers, access policy and validity are versioned. Historical assignments retain the versions applied at the time.
7. No identifier presence, syntax, uniqueness or assignment status proves legal identity, capacity, authority or ledger ownership.

### Ownership boundaries

| Concern | Owner | Contract boundary |
|---|---|---|
| Jurisdiction profile, legal form, issuing authority recognition, permitted verification channels and verifier eligibility | #627 | Supplies exact versioned `jurisdiction_profile_ref`, `authority_ref`, channel and eligibility references. #629 does not mint or redefine those references. |
| Legal person, arrangement, accounting entity and capacity subject kinds | #628 / #623 | Supplies the typed subject references and permitted subject-kind constraints. |
| Identifier type/version, assignment, sensitivity, uniqueness/normalization and protected-value access | #629 | This document. |
| Claims, evidence, provenance, verification decisions and decision history | #630 | Consumes `identifier_assignment_ref` as the typed value/target of `HAS_REGISTRATION_IDENTIFIER`; the legal/accounting/capacity subject remains the claim subject. |
| Existing party-ID consumers and compatibility | #632 | Preserve book-local IDs and no-auto-rewrite boundary. |
| Canonical accounting entity and Books ledger ownership | #623 | Identifier assignment does not create or assign an accounting entity or ledger owner. |

The #627 contract defines the semantic fields `jurisdiction_profile_ref` + `profile_version` and `authority_ref` + version, including authority competence and scope. The exact authority/channel/verifier catalogue and candidate-specific bindings are merged in [PR #992](https://github.com/chrissherlock/entry/pull/992) and [PR #993](https://github.com/chrissherlock/entry/pull/993); #629 AC-02.1.4 is VERIFIED. Candidate type records remain **candidate / not enabled** following #627's acceptance of the design contract; each explicitly unresolved jurisdictional eligibility case and type-specific sensitivity/purpose/subject condition must still be resolved before any type can be permitted.

## 2. Reference and lifecycle model

| Concept | Stable reference | Required attributes | Consumer rule |
|---|---|---|---|
| Identifier type definition | `identifier_type_ref` + immutable `type_version` | Jurisdiction profile ref/version; issuer authority ref/version; issuer's type name/code; permitted subject kinds; sensitivity class; purposes/consumers; effective interval; format/normalization rule ref; uniqueness scope; verification requirements. | Non-sensitive catalogue metadata only. A type ref is not a value or proof of assignment. |
| Identifier assignment | `identifier_assignment_ref` | Explicit #628 typed subject ref; type ref/version; protected-value ref where collection is authorised; asserting actor/source; asserted and legal-effective times; assignment lifecycle events. | Opaque ref may be used by #630. Assignment means asserted association, not verification. |
| Protected value | `protected_value_ref` | Payload, key/version metadata and access/retention policy, only if a separate lawful-purpose and security approval exists. | Resolvable only by the dedicated restricted-value boundary. Never returned by generic APIs. |
| Verification decision | #630 `verification_decision_ref` | Exact claim and claim version; evidence set; profile/authority/channel/verifier-rule versions; identifier type/assignment versions; method, actor, outcome and time. | #629 does not create or infer this decision. |

An assignment must target a typed #628 subject. It must not use a bare Core party ID, tenant identity subject, Books ledger ID, trading name or caller-supplied `entity_id`. A type's permitted subject kinds are explicit and versioned. A branch/establishment or capacity subject is allowed only where #627/#628 have defined it. A registration number does not create a legal person.

### Assignment lifecycle

- Assertion, correction, supersession, expiry, suspension and revocation are distinct lifecycle events.
- A correction creates a new immutable assignment version/event; it does not overwrite historical claim or decision inputs.
- Expiry/revocation changes current reliance, not historical truth about what was asserted or decided at an earlier time.
- A missing, unresolved, expired, revoked or superseded type/profile/authority version fails closed for any operation requiring a currently supported identifier.
- The assignment lifecycle is not the #630 verification state machine. Do not put a mutable `verified` flag on an assignment.

## 3. Australian candidate identifier catalogue

The following are source-backed candidate type families. Exact #627 profile/authority/channel/verifier references are mapped for the supported candidate rows; unsupported jurisdictional families remain unresolved. No candidate is enabled or permitted for implementation merely because the design contract has been accepted; all type-specific sensitivity/purpose/subject conditions must also be satisfied and separately approved. Codes below are stable proposed #629 type keys, not authority references.

| Proposed type key | Issuer / jurisdiction | Scope and subject constraints | Evidence-backed treatment | Current disposition |
|---|---|---|---|---|
| `AU.ABR.ABN` | Australian Business Register / Registrar of the ABR; Commonwealth | 11-digit Australian Business Number. ABNs can be issued to different enterprise forms, including individuals/sole traders, partnerships and companies. The ABN is not a legal-person identifier. | ABR publishes an ABN Lookup view and separates public from non-public data. ABN public data may include entity type and legal name; sole traders are individuals, not separate legal persons. An ABN alone does not prove GST registration or identity. [S1][S2][S3] | Candidate public reference; subject-specific privacy and non-disclosure controls required. Not an identity-verification result. |
| `AU.ASIC.ACN` | Australian Securities and Investments Commission; Commonwealth | 9-digit Australian Company Number issued to a company on registration under the Corporations Act 2001. | ASIC identifies the ACN as a unique company identifier and publishes the modified modulus-10 check-digit method. [S4][S5] | Candidate public reference for company subjects only; no other subject kinds. |
| `AU.ASIC.ARBN` | ASIC; Commonwealth | 9-digit Australian Registered Body Number for registered Australian bodies and foreign companies. | ASIC describes the ARBN as a unique 9-digit number for registered bodies. [S6][S7] | Candidate public reference; registered-body type and home jurisdiction still require profile evidence. |
| `AU.ASIC.ARSN` | ASIC; Commonwealth | Australian Registered Scheme Number for a registered managed investment scheme. The scheme, not its responsible entity or investors, is the relevant subject. | ASIC's organisation-register guidance includes ARSN as a scheme search identifier; ASIC regulatory material uses ARSN to identify registered schemes. [S8][S9] | Candidate scheme reference. Do not treat it as the responsible entity's ACN/ARBN or an investor identifier. Exact syntax/uniqueness rule awaits the issuer's authoritative specification. |
| `AU.NSW.FAIR_TRADING.ASSOCIATION` | NSW Fair Trading; NSW | Incorporated-association incorporation number. | NSW's register exposes association name, incorporation number, incorporation date and status. [S10] | Candidate NSW-only public reference. |
| `AU.VIC.CAV.ASSOCIATION` | Consumer Affairs Victoria; Victoria | Incorporated-association registration number. | CAV's public register is searchable by registration number and the certificate records the registration number. [S11] | Candidate Victoria-only public reference. |
| `AU.QLD.FAIR_TRADING.ASSOCIATION` | Queensland Office of Fair Trading; Queensland | Incorporated-association registration number. | Queensland's public register exposes the association's registration number. [S12] | Candidate Queensland-only public reference. |
| `AU.SA.CBS.ASSOCIATION` | Consumer and Business Services; South Australia | Incorporated-association registration number. | SA's official register supports searches by registration number. [S13] | Candidate SA-only public reference. |
| `AU.WA.CONSUMER_PROTECTION.ASSOCIATION` | WA Consumer Protection; Western Australia | Incorporated Association Registration Number (IARN). | WA's current official form states that IARN is a unique 9-character number (A + seven digits + letter) and is not the ABN. [S14] | Candidate WA-only public reference. Do not validate it as an ABN or ACN. |
| `AU.NT.ASSOCIATIONS_COMPLIANCE.ASSOCIATION` | NT Associations Compliance; Northern Territory | NT incorporated-association incorporation number. | NT Government describes an incorporation number issued to an incorporated association and compares its role to an ACN, but the source reviewed does not define a stable syntax. [S15] | Candidate NT-only reference; preserve as issuer text until an authoritative format/authority reference and public-disclosure classification are available. |
| `AU.NSW.FAIR_TRADING.LP` / `AU.NSW.FAIR_TRADING.ILP` | NSW Fair Trading; NSW | Registration number for a conventional limited partnership or incorporated limited partnership, respectively. The two legal forms remain distinct. | NSW maintains a register with organisation name, registration number and organisation type for LPs and ILPs. [S16] | Candidate NSW-only public reference; type code must distinguish LP from ILP. |

### Deliberately unresolved jurisdictional identifier families

- **ACT and Tasmania incorporated associations:** the reviewed official sources establish the statutory registration regimes, but did not establish a reliable standalone identifier name/format and issuer reference for the proposed catalogue. Do not fabricate one or substitute the ABN. Resolve with the relevant authority before adding a type.
- **Other State/Territory limited partnerships and ILPs:** #627 establishes the relevant statutory form coverage, but the source set reviewed for this issue does not yet establish each registry's identifier semantics. NSW evidence must not be copied to other jurisdictions. Add a type only after the local issuer confirms the identifier and registry scope.
- **ACT/NT conventional LP availability:** #627 has recorded an unresolved conflict between primary Partnership Act structure and ABLIS service descriptions. No LP identifier type is created for either jurisdiction until #627 resolves availability and the issuing authority confirms registration.
- **Business names and trading names:** a business name is a registered name/relationship, not a legal person. ASIC's Business Names Register is searchable by name or holder and links the holder's ABN/ACN; the sources reviewed do not establish a general standalone business-name identifier to use as a legal-entity key. Historical trading names are not registered business names. [S17]
- **ACNC charity registration:** ACNC states it does not issue a separate charity registration number; the charity's ABN is used to search the Charity Register. Do not invent an ACNC number type or treat charity status as a new legal person. [S18]
- **USI, RSE identifiers, licences and permits:** these may identify a superannuation product, regulatory registration, licence, permit or reporting object rather than a legal person. They are out of this bounded entity-registration catalogue unless a future owner decision defines the exact subject kind and issuer contract.
- **Foreign identifiers:** do not assume an overseas company number, EIN, VAT number or foreign tax identifier is an Australian identifier type. Each requires a country/jurisdiction profile, issuer and source-backed rules.

### Subject and identity examples

| Scenario | Identifier implication | Prohibited inference |
|---|---|---|
| Sole trader with an ABN | ABN may identify the enterprise registration; the individual remains the legal person. | Do not create a second legal person or accounting entity from the ABN. |
| Company with ACN and ABN | ACN identifies the company; ABN is a separate ABR registration identifier. Preserve both typed references. | Do not treat ABN as interchangeable with ACN or infer GST registration from ABN alone. |
| Foreign company with ARBN | ARBN identifies its Australian registration as a foreign company. | Do not infer home-law legal personality from ARBN alone. |
| Incorporated association | Use the association's jurisdiction-specific incorporation number where source-backed. | Do not substitute ABN or another State's association number. |
| Trust with ABN | ABN may be associated with tax treatment of the trust/trustee in a stated capacity. | Do not infer that the trust is a separate legal person. |
| Charity | Use the ABN as the ACNC search identifier; store charity status as a separately sourced registration/status fact. | Do not create an ACNC-specific registration number. |
| Business/trading name | Represent the name-to-holder relationship; holder identity uses the holder's own typed identifier. | Do not treat the name as a separate legal person or a generic entity ID. |

## 4. Sensitivity and permitted-purpose matrix

The sensitivity class belongs to a versioned identifier type, but the same type may relate to different subject kinds and disclosure contexts. Public availability of a number does not make all associated personal data public or remove purpose/privacy obligations.

| Class | Default generic-registry treatment | Examples / evidence | Required controls |
|---|---|---|---|
| `PUBLIC_REFERENCE` | May be represented as a non-sensitive public reference only after #627 authority/profile binding and type-level purpose approval. | ABN, ACN, ARBN, ARSN and jurisdictional register numbers where the issuer confirms public searchability (NSW, Victoria, Queensland, South Australia, Western Australia, and NSW LP/ILP registers). ABR public data may still be suppressed for exceptional safety grounds. The NT incorporation number's public-disclosure status is not established by the source reviewed and remains unclassified. [S1][S2][S10]–[S14][S16] | Retain issuer/type/profile context and status/source timestamp; minimise related personal data; respect suppression and source terms; no automatic identity verification. |
| `BUSINESS_RESTRICTED` | Deny by default in generic projections; a separately approved type may expose only minimal metadata. | Commercial or regulatory identifiers whose register or use is not generally public. No named type is approved in this class by this catalogue. | Document legal purpose, authorised consumer, access role, disclosure, retention and issuer scope before enabling. |
| `PERSONAL_RESTRICTED` | Excluded from the generic registry by default. No raw value in party, entity, claim, search, export or ordinary audit projections. | Individual government-related identifiers such as driver licence, Medicare and Australian passport numbers; individual healthcare identifiers. OAIC identifies these as government-related identifiers and notes that some are subject to additional laws. [S19] | A separate lawful purpose and dedicated restricted-value design are required; APP 9 restrictions apply in their statutory scope. No general permission to collect, adopt, use or disclose is implied. |
| `PROHIBITED_GENERIC` | Do not collect or store in the generic registration-identifier registry. | Tax File Numbers (TFNs). The TFN Rule regulates individual TFN information; Taxation Administration Act ss 8WA/8WB separately restrict unauthorised requirements/recording/use/disclosure, and the Rule says TFNs must not be used as part of a national identification system. [S20][S21] | No generic registry exception. A future tax-specific workflow would require a separate legal-purpose, privacy/security and implementation approval. |

### Classification caveats

1. **ABN is not intrinsically non-personal.** It may be held by an individual sole trader. The ABN itself is a public ABR reference in ordinary cases, but associated personal details can be non-public or subject to non-disclosure. A public reference class does not authorise copying ABR non-public data.
2. **APP 9 is not a universal ban on every private-sector handling of government identifiers.** It regulates adoption, use and disclosure in its statutory scope. The product default remains deny for the generic registry; a separate workflow must establish its own legal basis and controls.
3. **TFN handling is more restrictive.** The TFN Rule's scope is individual TFN information; the Taxation Administration Act protections also cover TFNs beyond individuals. The generic registry is not a tax-purpose system and therefore does not accept TFNs.
4. `PROHIBITED_GENERIC` is an Entry product policy class, not a claim that no lawful system may ever handle the identifier for its legislated purpose.
5. No restricted or prohibited type is enabled by this document. No exception is approved.

## 5. Uniqueness, normalization and syntax validation

### Uniqueness contract

A uniqueness claim is valid only within the issuer's documented scope and for the relevant time interval. The comparison key is conceptually:

`(jurisdiction_profile_ref, authority_ref, identifier_type_ref, type_version, subject_kind, issuer_scope, canonical_value, checked_at)`

- Never assume global uniqueness across authorities, jurisdictions, type families or subject kinds.
- A duplicate/collision is a review signal, not proof that two subjects are the same and never an automatic merge instruction.
- Record the issuer scope and time of each uniqueness check. A result without scope/time is not a reliable uniqueness assertion.
- Preserve cancelled, expired, revoked and superseded assignments as history. Do not reuse a value for a new subject unless the issuer's authoritative rule explicitly establishes whether reuse is possible and under what conditions.
- Do not infer uniqueness from a format/check digit. Syntax validity and issuer-confirmed uniqueness are different results.
- The same numeric string under ABN, ACN, ARBN or a State association type is not the same identifier.

### Type-specific syntax/normalization rules

| Type | Source-backed syntax | Permitted normalization | Validation boundary |
|---|---|---|---|
| ABN | 11 digits; ABR/ATO check-digit algorithm (modulus 89). [S22] | Preserve the submitted representation. For a display-form input, remove only permitted ASCII grouping spaces before validation; reject other punctuation, non-ASCII digits, wrong length and malformed input. Do not silently repair. | Check digit validates format only. ABR Lookup/current issuer result is a separate authority check; GST status is a separate status fact. |
| ACN | 9 digits; ASIC modified modulus-10 check digit. Display grouping spaces are not part of the number. [S5] | Preserve original input; remove only the official display spaces for validation. No generic punctuation stripping or digit coercion. | Check digit validates syntax only; current company status/name/identity requires ASIC source evidence. |
| ARBN | 9 digits. [S6] | No extra transformation beyond a documented issuer presentation rule. | Do not reuse the ACN check-digit algorithm unless ASIC expressly specifies it for ARBN. Confirm current registered-body record separately. |
| ARSN | Issuer-specific scheme number; exact validation rule not established in the source set for this gate. | Preserve issuer representation; no assumed ACN/ARBN algorithm. | Obtain ASIC's authoritative scheme-number format and record scope before implementing validation. |
| State/Territory association or LP/ILP number | Issuer-specific; WA IARN is documented as A + seven digits + letter; other local formats are not assumed. [S10–S16] | Preserve issuer's exact canonical form; no cross-jurisdiction formatting rule. | Validate against the correct jurisdictional register/type. No cross-state uniqueness assumption. |

### Result dimensions must remain separate

- `NORMALIZATION_RESULT`: whether a versioned, lossless issuer-approved canonical representation was derived.
- `SYNTAX_RESULT`: whether the representation conforms to the type/version format and any published check digit.
- `ISSUER_STATUS_RESULT`: whether the issuer's current source recognises the identifier and reports a current/cancelled/expired/etc. status.
- `UNIQUENESS_RESULT`: whether a collision was observed within a stated issuer scope and time; absence of a collision is not proof of legal identity.
- `ASSIGNMENT_LIFECYCLE`: asserted, active, expired, suspended, revoked, corrected or superseded under #629's assignment lifecycle.
- `VERIFICATION_DECISION`: #630's separately attributable decision for the exact claim version and evidence set.

No one result implies another. In particular, `SYNTAX_VALID`, `NO_COLLISION_OBSERVED`, `ISSUER_RECORD_FOUND` and `ASSIGNMENT_ACTIVE` are not `IDENTITY_VERIFIED`.

### Negative cases

1. Correct ABN checksum but ABR record cancelled: syntax valid; issuer status cancelled; no current reliance.
2. Correct ABN attached to a different subject: do not infer the claimant is the issuer-record subject; require #630 evidence/decision.
3. Same digits submitted as ABN and ACN: retain separate type namespaces and issuer checks.
4. ACN with wrong check digit: syntax invalid; do not autocorrect.
5. Local association number submitted without jurisdiction/issuer: unresolved, not guessed from prefix.
6. ARSN with plausible nine-digit syntax but no authoritative format rule: syntax unverified; do not apply ACN rules.
7. ABN present but no separate GST registration: do not infer GST registration from ABN presence. [S23]
8. Identifier appears in an old legacy field: do not normalize, classify or verify it automatically.

## 6. Protected-value security and disclosure controls

No protected-value storage or access is authorised by this design. If a future separately approved feature is proposed, it must meet all of the following controls before implementation.

### Storage and key boundary

1. Keep restricted values out of ordinary Core party rows, general-purpose registry tables, search indexes, analytics dimensions, event payloads and generic API objects.
2. A domain record may retain only an opaque `protected_value_ref` and minimum non-sensitive type/version context.
3. A dedicated protected-value service owns encryption/decryption, key versioning, access checks, masking and retention/deletion enforcement. Ordinary application services do not receive plaintext except for the narrowly authorised operation.
4. Keys and key-management permissions are separate from the application database and ordinary application credentials. Define rotation, revocation, backup protection and recovery before implementation; this contract selects no algorithm or KMS product.
5. Plain hashes of low-entropy personal identifiers are prohibited as a substitute for protected storage. Any deterministic comparison token requires a separate threat model, keyed and purpose/scope-bound design, access controls and rotation plan.

### Access and disclosure

- Assignment, protected value, masked representation, claim, verification decision and audit history have separate permission decisions.
- Book membership or access to a claim/assignment does not grant plaintext access.
- Decryption requires an authorised actor/service, explicit purpose, exact target ref, policy decision and auditable outcome. Cross-book identity links do not grant cross-book value access.
- Generic APIs return opaque refs and approved non-sensitive type metadata only. Masked output is separately authorised and must not reveal a reusable suffix/prefix/pattern that enables enumeration or reconstruction.
- Bulk exports, background jobs, support tools, search/matching and admin interfaces use the same policy gate; no alternate path bypasses the protected-value service.
- Privileged/break-glass access is separately approved, time-bounded, attributable, revocable and independently reviewable.
- Authorisation failure, policy-service failure or audit-write failure fails closed; no plaintext disclosure occurs.

### Audit

Record only actor/service ref, purpose, target opaque ref, operation, policy version, outcome, event time and correlation ref. Never record plaintext, masked values, raw requests/responses, credentials, decryption material or reusable tokens. Audit retention must be separately justified; even a hash can be linkable and is not automatically safe.

### Retention, deletion, legal hold and restore

- Define separate retention classes for protected payload, assignment metadata, access audit and #630 verification/evidence history. Do not invent one universal retention period.
- A retention schedule must name its legal/purpose basis, owner, start event, review event, deletion trigger and legal-hold interaction.
- Deletion must account for replicas, caches, search indexes, exports, backups and derived comparison material. A minimal tombstone may be retained only where lawful and demonstrably non-sensitive; do not retain a hash by default.
- Key destruction/cryptographic erasure may contribute to deletion but does not replace removal from caches, exports, replicas or backups where required.
- A legal hold suspends only the affected deletion obligation and must be scoped, attributable, reviewed and released explicitly.
- Restore occurs under quarantine until deletion/hold state, key status, access grants and revocations are reconciled. No value may be resurrected by restoring an older backup.
- #630 owns evidence payload/decision retention and #627 owns jurisdiction/profile evidence obligations. #629 stores only the minimum assignment/protected-value linkage and access audit required by its own policy.

### Threat-model acceptance cases

| Threat / failure | Required outcome |
|---|---|
| Ordinary party/profile/claim read | No plaintext or reusable masked value. |
| Caller has claim/assignment access but no protected-value grant | Cannot decrypt, enumerate or infer the value. |
| Logs, traces, metrics, exceptions, exports or support bundles | No plaintext, credentials, raw source payload or reusable token. |
| Grant expired/revoked or wrong book/purpose | Subsequent access denied; prior retrieval capability revoked where feasible. |
| Policy service, key service or audit write unavailable | Fail closed; no plaintext disclosed. |
| Key rotation/recovery | Old key access revoked according to approved schedule; historical records retain key-version provenance without exposing the value. |
| Legal hold / deletion / backup restore | Hold is honoured; deleted values are not resurrected; restore remains quarantined until reconciled. |
| Two books share a tenant identity anchor | No implied shared protected-value permission. |
| Privileged support or break-glass | Explicit, time-bounded approval and independent audit; no standing unrestricted operator access. |

These are design threat-model decisions and synthetic review cases, not implementation tests or evidence of runtime assurance.

## 7. Legacy inline identifier disposition

### Current source boundary

The AC-01 audit found nullable `tax_identifier_type` and `tax_identifier_value` text fields in the book-scoped Core party profile. The service writes and returns them through the existing party API. This finding is source-only; no stored values, counts, samples, exports or production records were inspected.

The fields are legacy inline profile data, not a canonical identifier catalogue, assignment or protected-value service. Field presence, a type string, plausible syntax or a successful API round-trip does not establish collection authority, correctness, uniqueness or verification.

### Required disposition

1. **No auto-promotion:** never copy a legacy value automatically into `identifier_assignment_ref` or `protected_value_ref`; do not automatically classify, normalize, verify, match across books or create a claim.
2. **No silent disclosure expansion:** a future generic party/registry response must not expose restricted/prohibited values. Any change to current read/write behaviour requires a separate bounded implementation issue, compatibility review and explicit approval.
3. **No implicit allow-list:** existing arbitrary text fields do not become an approved type catalogue. New generic writes must be gated by a separately accepted type/purpose policy before a catalogue is enabled.
4. **No production inspection:** source/schema metadata and synthetic fixtures only. Production-value inspection, aggregate profiling, export, redaction, migration, backfill or deletion requires separate scope, privacy/security review and an operator plan.
5. **Retention and legal hold:** the data owner must decide retention/deletion under the applicable legal and business basis. This issue neither blanket-deletes nor indefinitely retains existing values.
6. **Local/tutorial transition:** any local tutorial snapshot transition must be separately approved as a one-off upgrade or explicit reset/reseed with preflight, backup, transactionality, reconciliation and recovery. No permanent old-alpha compatibility layer, dual-write or automatic production backfill.
7. **Preserve unrelated records:** preserve existing party IDs and unrelated party/payment/evidence references. Identifier disposition must not delete/rekey a party or change ledger ownership, legal identity or historical transactions.

### Future disposition record

Before any implementation, record each source/read/write/serialization/export path and its proposed disposition (retain under existing controls, restrict, redact, migrate, delete or reset), legal/retention/hold basis, backup treatment, reconciliation evidence, rollback and recovery. Record no actual identifier values. #632's accepted boundary requires preserving book-local `pty_...` identifiers and exact book semantics; it does not authorise ID rewrite or cross-book identity matching.

### Synthetic negative cases

- Field absent: do not create an empty assignment.
- Field populated with unknown/unsupported type: do not classify, normalize, copy or verify automatically.
- Value resembles a known public identifier: shape alone does not authorise reclassification or disclosure.
- Generic party projection returns a legacy field today: record the source risk; do not change runtime behaviour in this design issue.
- Local tutorial database requires transition: separately approved one-off upgrade/reset only; preserve unrelated records and references.

## 8. Explicit exclusions and unresolved decisions

- No generic allow-list is enabled by this document.
- No TFN, driver licence, passport, Medicare or other personal-restricted value is approved for the generic registry.
- No protected-value service, encryption algorithm, key-management product, schema, API, runtime validation, migration, backfill, redaction or data operation is implemented or authorised.
- No jurisdiction/profile/authority reference is fabricated. Exact #627 references are used only for the candidate rows mapped in the merged catalogue; unsupported jurisdictional identifier families and unresolved type eligibility remain disabled.
- No unsupported State/Territory association or LP/ILP identifier format is inferred from another jurisdiction.
- No business-name or ACNC charity identifier is invented.
- No identity, capacity, GST status, legal personality or Books ledger ownership is inferred from identifier syntax/presence/uniqueness.

## 9. Source register

All sources below were checked on 2026-12-27. Official issuer/regulator/legislation sources are preferred. The source supports only the proposition stated; it does not certify an individual identifier or entity.

| ID | Source | Evidence used / limitation |
|---|---|---|
| S1 | ABR, [Your ABN details on the ABR](https://www.abr.gov.au/business-super-funds-charities/applying-abn/your-abn-details-abr) | Distinguishes public and non-public ABR fields; public ABN data includes ABN, status, entity type and legal name; some details can be withheld. |
| S2 | ABR, [Sole trader](https://www.abr.gov.au/business-super-funds-charities/applying-abn/abn-entitlement/sole-trader) | Individuals carrying on an enterprise may be entitled to an ABN; the individual is the sole trader and remains legally responsible. |
| S3 | ASIC, [Australian Company Number (ACN)](https://www.asic.gov.au/for-business-and-companies/companies/register-a-company/australian-company-number-acn) | ACN is company-specific; ABN is used across business forms including sole traders and partnerships; company is a separate legal entity. |
| S4 | ASIC, [ACN glossary](https://www.asic.gov.au/glossary/australian-company-number-acn) | ACN is a unique 9-digit number issued to a company on registration. |
| S5 | ASIC, [Datastream Messages Specification, Appendix B — ACN Check Digit](https://download.asic.gov.au/media/4287740/messspec.pdf#page=137) | Modified modulus-10 check digit; display spaces are not part of the ACN. Technical format source, not an identity-verification source. |
| S6 | ASIC, [ARBN glossary](https://www.asic.gov.au/glossary/australian-registered-body-number-arbn) | ARBN is a unique 9-digit number issued to registered bodies, including registered Australian bodies and foreign companies. |
| S7 | ASIC, [Registered Australian bodies](https://www.asic.gov.au/for-business-and-companies/nfps-and-charities/registered-australian-bodies) | Describes ASIC registration and ARBN for registered Australian bodies. |
| S8 | ASIC, [Company and organisation registers](https://www.asic.gov.au/online-services/search-asic-registers/company-and-organisation-registers) | ASIC register search includes company/organisation name, business name, ACN, ARBN and ARSN. |
| S9 | ASIC, [RG 34 Auditor obligations: Reporting to ASIC](https://download.asic.gov.au/media/heylfvkx/rg34-published-18-september-2025.pdf#page=21) | Uses ARSN as a registered scheme identifier in regulator reporting; exact scheme-number format not established by this source. |
| S10 | NSW Government, [NSW incorporated associations register](https://www.nsw.gov.au/business-and-economy/incorporated-associations/nsw-incorporated-associations-register); [NSW LP/ILP register guidance](https://www.nsw.gov.au/business-and-economy/running-a-business/limited-and-incorporated-limited-partnerships-nsw) | Official registers expose association and LP/ILP registration numbers and organisation types. |
| S11 | Consumer Affairs Victoria, [Search for an incorporated association](https://www.consumer.vic.gov.au/clubs-and-fundraising/incorporated-associations/search-for-an-incorporated-association); [registration process](https://www.consumer.vic.gov.au/clubs-and-fundraising/incorporated-associations/incorporated-association-registration-process) | Public register searchable by registration number; certificate records registration number. |
| S12 | Queensland Government, [Request information about an incorporated association](https://www.qld.gov.au/community/fair-trading/associations-charities-and-non-for-profits/incorporated-associations/request-information-about-an-incorporated-association) | Public register exposes association registration number. |
| S13 | SA Government, [Check for registered associations](https://www.sa.gov.au/topics/family-and-community/community-organisations/incorporated-associations/check-for-registered-associations) | Official register searchable by registration number. |
| S14 | WA Consumer Protection, [Associations information statement](https://www.consumerprotection.wa.gov.au/associations-information-statement); [2026 form](https://www.consumerprotection.wa.gov.au/system/files/documents/2026-07/infostatement0726.pdf#page=3) | IARN is a unique 9-character identifier, A + seven digits + a letter; explicitly distinct from ABN. |
| S15 | NT Government, [Start an incorporated association](https://nt.gov.au/industry/licences/incorporated-associations/start-an-incorporated-association); [fact sheet](https://nt.gov.au/__data/assets/pdf_file/0010/1205929/starting-an-incorp-association-fact-sheet.pdf#page=1) | NT issues an incorporation number; the reviewed source does not establish a precise format. |
| S16 | NSW Service, [Register a limited partnership](https://www.service.nsw.gov.au/transaction/register-a-limited-partnership); NSW Government, [Limited and incorporated limited partnerships](https://www.nsw.gov.au/business-and-economy/running-a-business/limited-and-incorporated-limited-partnerships-nsw) | NSW Fair Trading register holds LP/ILP registration numbers and type; do not generalise to other jurisdictions. |
| S17 | ASIC, [Business names register](https://www.asic.gov.au/online-services/search-asic-registers/business-names-register) | Register searchable by business name or holder; trading names are not registered business names. No separate general business-name ID is established by this page. |
| S18 | ACNC, [Common questions about the application process](https://www.acnc.gov.au/for-charities/start-charity/apply/common-questions-about-application-process) | ACNC does not issue a separate charity registration number; ABN is the unique identifier for ACNC registration. |
| S19 | OAIC, [APP 9 guidelines — government-related identifiers](https://www.oaic.gov.au/privacy/australian-privacy-principles/australian-privacy-principles-guidelines/chapter-9-app-9-adoption%2C-use-or-disclosure-of-government-related-identifiers) | Examples include Medicare, Centrelink, driver licence and Australian passport numbers; some are governed by additional laws. |
| S20 | OAIC, [Privacy (Tax File Number) Rule 2015](https://www.oaic.gov.au/privacy/privacy-guidance-for-organisations-and-government-agencies/handling-personal-information/the-privacy-tax-file-number-rule-2015-and-the-protection-of-tax-file-number-information); [current Rule text](https://www.ato.gov.au/law/view/view.htm?PiT=99991231235958&docid=OPS%2FTFN20151%2F00001) | Rule regulates collection, storage, use, disclosure, security and disposal of individual TFN information; includes no national identification system use. |
| S21 | [Taxation Administration Act 1953](https://www.legislation.gov.au/C2004A00824/latest/text) ss 8WA–8WB | Unauthorised TFN requests/recording/use/disclosure are restricted; confirm current consolidation and any exception before a tax-specific workflow. |
| S22 | ATO, [Payment Reference Number validation guide](https://softwaredevelopers.ato.gov.au/sites/default/files/resource-attachments/DSP_guide_to_Payment_Reference_Number_%28PRN%29_validation.pdf#page=4) | Documents the 11-digit ABN modulus-89 check-digit routine; validation source only. |
| S23 | ATO, [GSTR 2017/1](https://www.ato.gov.au/law/view/document?DocID=GST%2FGSTR20171%2FNAT%2FATO%2F00001) | ABN alone is not evidence of GST registration; current GST status is a separate fact. |

## 10. Verification and acceptance boundary

The source-backed candidate catalogue, sensitivity rules, normalization/uniqueness contract, protected-value threat model and legacy disposition are design outputs. They do not enable any identifier type or protected-value feature.

Before an identifier type can be marked permitted, the record must contain:
- exact #627 `jurisdiction_profile_ref` and `profile_version`;
- exact #627 `authority_ref` and version, with competence/scope and validity;
- issuer's authoritative type/subject eligibility and format/uniqueness rules;
- #628 subject-kind compatibility;
- #629 sensitivity class, permitted purpose/consumer, access and retention policy;
- #630 verification channel/verifier-rule and decision semantics where verification is required.

AC-02.1.4's exact #627 reference binding is VERIFIED against merged PRs #992/#993 and the 12-row candidate binding matrix. AC-04.1 is VERIFIED: #627 explicitly accepted the complete #629 deliverable in [comment 8115682187](https://github.com/chrissherlock/entry/issues/627#issuecomment-8115682187). This acceptance is design-only and does not authorise implementation or enable candidate types. Each type remains disabled until its own eligibility conditions and separate implementation approvals are satisfied.
