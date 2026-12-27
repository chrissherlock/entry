# Identity claims, evidence and verification data dictionary

**Owner:** [#1000](https://github.com/chrissherlock/entry/issues/1000)  
**Design authority:** [#630](https://github.com/chrissherlock/entry/issues/630)  
**Consumer:** [#625](https://github.com/chrissherlock/entry/issues/625)  
**Implementation:** \`src/models/erp/identity-verification-schema.js\` and \`src/models/erp/identity-verification.js\`.

## 1. Storage and security boundary

All records live in the ERP database for exactly one Bookkeeping System. Every operational table carries \`system_ref\`; composite foreign keys bind cross-table references to that same system. \`ensureIdentityVerificationSchemaV1(db, { systemRef })\` is an explicit, additive installer and is not invoked by normal ERP database startup. A partial or unknown installation fails closed.

The schema stores typed opaque references and non-payload provenance only. It does not store raw protected identifiers, protected-value references, evidence bytes, payload text, storage URIs, credentials, signed URLs or reusable comparison tokens. Evidence digests are integrity metadata only; they are not evidence of identity or verification.

Timestamps are UTC ISO-8601 values. \`*_at\` columns record the event or system-recorded instant named by the column; effective and recorded time are kept distinct.

## 2. Table and column dictionary

### \`erp_identity_schema_migrations\`

| Column | Meaning / constraint |
|---|---|
| \`version\` | Installed schema version; primary key. |
| \`name\` | Unique immutable migration identifier. |
| \`applied_at\` | UTC time the schema package was installed. |

### \`erp_identity_idempotency\`

| Column | Meaning / constraint |
|---|---|
| \`system_ref\` | Exact ERP system GUID; part of primary key. |
| \`request_ref\` | Caller-supplied bounded idempotency key; part of primary key. |
| \`operation\` | Controlled operation name to which the key is bound. |
| \`request_digest\` | Digest of the canonical operation and request payload; detects key reuse with changed input. |
| \`result_ref\` | Opaque reference to the immutable result created by the operation. |
| \`created_at\` | UTC time the idempotency record was created. |

### \`erp_identity_claims\`

| Column | Meaning / constraint |
|---|---|
| \`claim_ref\` | Generated opaque claim identity; primary key and immutable. |
| \`system_ref\` | Exact ERP system GUID; unique composite scope with \`claim_ref\`. |
| \`current_version\` | Current immutable claim-version number; guarded monotonic pointer. |
| \`created_at\` | UTC time claim identity was created. |

### \`erp_identity_claim_versions\`

| Column | Meaning / constraint |
|---|---|
| \`claim_ref\`, \`version\` | Claim identity and positive version; composite primary key. |
| \`system_ref\` | Exact ERP system; composite foreign key to claim identity. |
| \`subject_kind\`, \`subject_ref\` | Typed #628 subject and opaque reference: LEGAL_PERSON, LEGAL_ARRANGEMENT, ACCOUNTING_ENTITY or CAPACITY_RELATIONSHIP. |
| \`predicate_ref\`, \`predicate_version\` | Exact #630 predicate and immutable version. |
| \`value_kind\` | REFERENCE, BOOLEAN, DATE or ENUM; inline values require an authoritative NON_SENSITIVE_INLINE predicate classification. |
| \`value_ref\`, \`value_version\` | Opaque, namespaced reference or approved non-sensitive typed value and version. Protected identifier values and protected-value references are excluded. |
| \`identifier_type_ref\`, \`identifier_type_version\` | Optional paired #629 identifier-type reference/version; never the identifier value. |
| \`origin\` | Controlled assertion provenance: CUSTOMER_ASSERTED, THIRD_PARTY_ASSERTED, AUTHORITY_SOURCED, LEGACY_IMPORTED or INTERNAL_DERIVED. |
| \`asserting_principal_ref\` | Opaque principal that made the assertion. |
| \`asserted_at\` | UTC time the assertion was made. |
| \`recorded_at\` | UTC time the claim version was committed. |
| \`reason_code\`, \`reason\` | Controlled reason code and bounded, redacted rationale. |
| \`supersedes_version\` | Optional immediately preceding version; must equal \`version - 1\`. |

### \`erp_identity_evidence_documents\`

| Column | Meaning / constraint |
|---|---|
| \`evidence_document_ref\` | Generated opaque evidence metadata reference; primary key. |
| \`system_ref\` | Exact ERP system; unique composite scope with evidence reference. |
| \`evidence_kind\` | DOCUMENT, SOURCE_RECORD, AUTHORITY_RESPONSE or OTHER_REFERENCE. |
| \`source_record_ref\` | Opaque reference to the source record; never source payload or URI. |
| \`source_authority_ref\`, \`source_authority_version\` | Optional paired #627 authority reference/version. |
| \`verification_channel_ref\`, \`channel_version\` | Optional paired #627 permitted-channel reference/version. |
| \`acquisition_method\` | Controlled method: CLAIMANT_UPLOAD, CUSTOMER_SUPPLIED, CERTIFIED_COPY, OFFICIAL_PORTAL_RETRIEVAL, OFFICIAL_API_RETRIEVAL, DIRECT_AUTHORITY_CONFIRMATION or OTHER_APPROVED_METHOD. |
| \`acquired_by_principal_ref\` | Principal who acquired/retrieved the source. |
| \`submitter_principal_ref\` | Optional distinct principal who supplied/submitted it. |
| \`acquired_at\` | UTC time of acquisition. |
| \`source_issued_at\` | Optional UTC issue time asserted by the source. |
| \`source_valid_from\`, \`source_valid_to\` | Optional source-validity interval; end must be later than start when both are present. |
| \`digest_algorithm\`, \`content_digest\` | Optional paired digest algorithm and digest value; integrity metadata only, never a decision. |
| \`recorded_at\` | UTC time evidence metadata was committed. |
| \`reason_code\`, \`reason\` | Controlled reason code and bounded, redacted acquisition rationale. |

### \`erp_identity_claim_evidence_links\`

| Column | Meaning / constraint |
|---|---|
| \`evidence_link_ref\` | Generated opaque immutable association reference; primary key. |
| \`system_ref\` | Exact ERP system. |
| \`claim_ref\`, \`claim_version\` | Exact immutable claim version receiving the evidence association. |
| \`evidence_document_ref\`, \`evidence_version\` | Exact evidence metadata reference/version; current schema supports version 1. |
| \`evidence_role_ref\`, \`evidence_role_version\` | Exact typed #630 role/version (SUPPORTS, CONTRADICTS, CONTEXTUAL or SUPERSEDED). |
| \`linked_by_principal_ref\` | Principal who created the association. |
| \`linked_at\` | UTC time the association was recorded. |
| \`reason_code\`, \`reason\` | Controlled reason and bounded rationale. |

### \`erp_identity_verification_decisions\`

| Column | Meaning / constraint |
|---|---|
| \`decision_ref\` | Generated opaque immutable decision reference; primary key. |
| \`system_ref\` | Exact ERP system; unique composite scope with decision reference. |
| \`claim_ref\`, \`claim_version\` | Exact claim version assessed; composite foreign key. |
| \`finding\` | SUPPORTED, NOT_SUPPORTED or INCONCLUSIVE. |
| \`assessment_method\` | DOCUMENT_REVIEW or INDEPENDENT_AUTHORITY_CONFIRMATION. |
| \`assurance_level\` | Derived from assessment method: DOCUMENT_REVIEWED or INDEPENDENTLY_AUTHORITY_CONFIRMED. |
| \`jurisdiction_profile_ref\`, \`profile_version\` | Exact #627 jurisdiction-profile reference/version. |
| \`legal_form_ref\`, \`legal_form_version\` | Optional paired #627 legal-form reference/version. |
| \`authority_ref\`, \`authority_version\` | Exact #627 authority reference/version. |
| \`verification_channel_ref\`, \`channel_version\` | Exact #627 permitted verification-channel reference/version. |
| \`verifier_eligibility_rule_ref\`, \`verifier_rule_version\` | Exact #627 verifier-eligibility rule/version. |
| \`verifier_principal_ref\` | Attributable verifier principal; eligibility is independently resolved. |
| \`rationale_code\`, \`rationale\` | Controlled reason code and bounded, redacted decision rationale. |
| \`effective_from\`, \`effective_to\` | Decision business-validity interval; optional end must be later than start. |
| \`recorded_at\` | UTC time the decision was committed. |
| \`supersedes_decision_ref\` | Optional predecessor decision in the same ERP system; composite self-reference. |

### \`erp_identity_decision_evidence\`

| Column | Meaning / constraint |
|---|---|
| \`decision_ref\` | Exact immutable decision; part of primary key and same-system foreign key. |
| \`system_ref\` | Exact ERP system. |
| \`claim_ref\`, \`claim_version\` | Exact claim version evaluated. |
| \`evidence_document_ref\`, \`evidence_version\` | Exact evidence metadata reference/version; current schema supports version 1. |
| \`evidence_role_ref\`, \`evidence_role_version\` | Exact evidence role/version that was considered. |
| *Composite foreign keys* | Require the decision, claim version, evidence and role association to belong to the same ERP system and exact claim version. |

### \`erp_identity_lifecycle_events\`

| Column | Meaning / constraint |
|---|---|
| \`event_ref\` | Generated opaque immutable lifecycle-event reference; primary key. |
| \`system_ref\` | Exact ERP system. |
| \`target_kind\`, \`target_ref\` | Target type and opaque reference: CLAIM, EVIDENCE or DECISION. |
| \`event_type\` | WITHDRAWN, SUPERSEDED, INVALIDATED, DISPUTE_OPENED, DISPUTE_RESOLVED, REVOKED or EXPIRED; interpreted against target kind. |
| \`affected_purpose\` | Explicit purpose scope, e.g. LEGAL_ENTITY_OWNER_ASSIGNMENT or IDENTITY_REVIEW. |
| \`effective_at\` | UTC business-effective instant of the lifecycle event. |
| \`recorded_at\` | UTC system-recorded instant. |
| \`actor_principal_ref\` | Attributable principal recording the event; dispute resolution requires independent authority. |
| \`reason_code\`, \`reason\` | Controlled reason code and bounded rationale. |
| \`correlation_ref\` | Opaque request/correlation reference linking the event to its initiating workflow. |

### \`erp_identity_current_decisions\`

| Column | Meaning / constraint |
|---|---|
| \`system_ref\`, \`claim_ref\`, \`claim_version\` | Composite primary key identifying the claim version whose current decision is projected. |
| \`decision_ref\` | Unique current decision reference; same-system foreign key. |
| \`version\` | Positive projection version; each update increments exactly one. |
| \`updated_at\` | UTC time the current-decision pointer was advanced. |
| *Pointer guard* | Insert/update triggers require exact claim-version binding; an update must advance to a decision that explicitly supersedes the prior pointer. Deletion is prohibited. |

## 3. Immutability and transaction rules

- Claim versions, evidence metadata, claim/evidence links, verification decisions, decision/evidence rows, lifecycle events, idempotency records and migration history reject UPDATE and DELETE.
- Claim identity cannot be deleted. Its current-version pointer advances only to the next appended version.
- Current-decision projection advances only to a same-system decision for the same claim version that explicitly supersedes the previous decision; it cannot be deleted.
- All mutation, idempotency and ERP audit writes share one SQLite transaction. Audit failure rolls back the complete mutation.
- Foreign-key enforcement is required by the runtime and checked before use. Composite foreign keys prevent cross-system references and bind each decision to the exact evidence-role set linked to the exact claim version.

## 4. Owning contracts and non-goals

- #627 owns jurisdiction profile, legal-form, authority, channel and verifier-eligibility catalogues.
- #628 owns typed legal-person, legal-arrangement, accounting-entity and capacity subject references.
- #629 owns identifier types, assignments, protected values and uniqueness; this schema stores only opaque assignment/type references where applicable.
- #630 owns the conceptual claim, evidence, provenance and verification contract.
- #625 owns the maker/checker legal-entity and Books-owner administration workflow. The #1000 resolver validates a decision; it does not assign an owner or ledger.
- Core Evidence Vault remains book-scoped and is not a substitute for this ERP-system-scoped identity evidence metadata runtime.

No production migration, source retrieval, payload access, legacy promotion/backfill, protected-value operation or real owner assignment is authorised by this data dictionary or #1000.
