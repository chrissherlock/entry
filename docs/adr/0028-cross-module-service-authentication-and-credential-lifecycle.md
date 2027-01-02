# ADR-0028: Cross-Module Service Authentication and Credential Lifecycle

- **Status:** Accepted
- **Date:** 2027-01-01 (proposed 2026-12-29)
- **Extends:** [ADR-0005](0005-erp-guid-per-erp-identity-db-and-three-tier-sod.md), [ADR-0007](0007-canonical-module-registry-and-identity.md), [ADR-0036](0036-module-scoped-permission-isolation-and-inter-module-trust.md)
- **Tracks:** [#1104](https://github.com/chrissherlock/entry/issues/1104)
- **Companion specification:** [Cross-Module Security Architecture](../specs/cross-module-security-architecture.md)

## Context

Entry already has multiple authentication-related capabilities:

- opaque `ent_` bearer service credentials with explicit permissions, optional ledger scope, expiry and revocation;
- managed integration credentials and generic service-token identities;
- signed `erp2` typed-principal context assertions with tenant identity, optional audience and accounting scope;
- first-party module-dispatch HMAC proofs using a shared internal secret.

The current `erp2` signer has an additional unsafe fallback: the standard `src/index.js` bootstrap does not pass an `identitySecret` override to `createApp()`, and `packages/shared-identity/index.js` resolves `ENTRY_IDENTITY_SECRET` before falling back to `SHA-256('entry-erp-local-identity-secret')`. If the environment variable is absent, this is a deterministic source-known signing key. The actual deployed environment value has not been inspected, so this is a confirmed code fallback, not proof of the current deployment's active key.

These mechanisms solve different problems. A service credential authenticates a caller; a typed context assertion conveys a principal identity; a producer proof identifies a trusted event producer. None is automatically a delegated grant to perform a particular operation at a receiver.

The current module-dispatch proof uses a shared secret and binds only canonical module key, module GUID and idempotency key. The shared identity token audience is optional in the current implementation. The service-token design does not, by itself, establish a uniform exact recipient audience and per-operation delegation contract.

## Decision (proposed)

1. Retain the existing `ent_` bearer-token implementation as an existing scoped API credential capability and a potential verifier/lifecycle component; do not treat a generic `service_token` as the canonical identity of a calling module or service. Current generic tokens resolve as `principalType: service_token`, `id: null` and credential `tokenId`; they have no required recipient/audience binding and expiry is optional. #639 explicitly denies generic service tokens at Core until a durable service-account principal, credential binding, membership and receiver support are implemented and accepted. Integration-linked credentials resolve a distinct tenant-local `integration` principal. Reuse of the existing verifier is an option, but cross-module use requires an explicit binding to a durable service identity, exact audience, expiry/revocation semantics and the approved delegation/receiver-authorisation contract. Do not introduce a second general-purpose bearer-token system without evidence that the existing mechanism cannot be safely extended.
2. Retain `erp2` as an eligible signed identity-context mechanism, subject to receiver-specific validation and the additional claims/constraints required by the approved security specification. It is not a permission grant.
3. Treat service authentication and initiating-principal context as distinct credentials/assertions with distinct issuers and validation rules. A service credential MUST authenticate the immediate caller (the canonical module/platform service identity); the context assertion MUST preserve the initiating subject and delegation chain. A tenant-scoped `service_account` principal under #639 is a possible initiating subject, not the module's immediate service identity. The credential-to-service binding and subject-to-service delegation MUST be explicit; neither identity may be inferred from a generic token name, token ID or dispatcher.
4. Require exact recipient/audience binding for every protected cross-module call. Wildcard and absent audience are not valid for the target contract.
5. Require per-service identity and credential isolation. A credential that allows one module to impersonate another is not acceptable as the default target.
6. Require expiry, revocation, rotation and compromise response. Long-lived credentials may be used only for the service-authentication layer with a documented rotation/revocation policy; per-operation authority remains separately time- and scope-bounded.
7. Evaluate per-module credentials, audience-restricted short-lived assertions, mTLS and token exchange against the deployment model before choosing the final combination. Do not infer that adopting mTLS or token exchange is necessary solely because they are recognised patterns.
8. Production MUST fail closed if a required identity or producer signing key is missing, blank, known, deterministic-from-source or otherwise unsafe. The `erp2` signer MUST NOT use the hard-coded fallback; development/test keys must be explicit and isolated from production. The standard process bootstrap must deliver the provisioned key through the approved secret mechanism, and key-domain separation from module-dispatch HMAC MUST be enforced.

## Alternatives considered

- **Reuse current shared HMAC as the complete authentication model:** rejected as a complete target because it uses a shared secret across first-party dispatchers and does not bind the full request security context.
- **Use `ent_` tokens alone:** insufficient because authentication and API permission do not automatically express the subject, delegation chain, recipient, event type and resource-scoped grant.
- **Use `erp2` alone:** insufficient because a typed identity assertion is not proof of the immediate service caller or delegated business permission.
- **Introduce an entirely new OAuth2/OIDC authorization server immediately:** not selected; this would add substantial infrastructure before the existing capability and deployment constraints have been fully assessed.
- **Require mTLS for every interaction:** remains an option for transport peer authentication, but does not replace application-level identity, delegation or receiver authorisation.

## Consequences

- Existing bearer-token and identity-context capabilities remain design inputs and potential building blocks.
- Authentication, subject provenance and delegated authority remain separate concerns.
- The security architecture must define exact issuer, audience, key/credential lifecycle and receiver validation contracts.
- Existing shared-secret dispatch paths require a bounded migration plan; no code migration is authorised by this Proposed ADR.
- Implementation remains blocked until this ADR and the companion ADR set are reviewed and accepted.

## Open questions for acceptance

- Can the existing `ent_` verifier be safely reused after credentials are bound to a durable `service_account` or canonical module-service identity, with exact audience and required expiry, or is a distinct service-credential registry required? How will that remain separate from managed `integration` principals?
- Confirm the relationship between a canonical module/platform service identity (the immediate actor) and a tenant-scoped `service_account` (the initiating subject). Which principal types may initiate tenant-owned autonomous work, and is a distinct typed `system` principal necessary or should that work use `service_account`/platform service identity?
- Should service authentication use per-module bearer credentials, mTLS, or layered controls?
- What deployment topology and operational controls are required for key rotation and revocation?
- Can the current `erp2` format be safely extended, or should a distinct cross-module delegation assertion be defined?


## Source-review clarification: erp2 identity assertions are not automatically audience-bound or revocable

The current shared identity implementation issues a signed typed-principal token with jti, tenant, principal, role/context claims and iat/exp. Normal authenticate()/identity-context issuance calls issueContextToken() without an audience; audience is optional. verifyContextToken() validates the signature, token version, typed principal, tenant GUID, roles and time claims, but does not require an exact recipient audience, consult a jti revocation list, or re-check the current principal/session record.

The generic standalone Leasing identity middleware uses verifyContextToken(), then independently resolves and compares the receiving tenant and reconstructs req.user from the signed claims. The stronger verifyAccountingScopeToken() API adds jti presence, optional exact expected audience, canonical accounting scope and live ledger ownership checks, but it is not used by that generic middleware path.

This is not automatically a defect: an erp2 token can be an identity assertion rather than a producer grant. The architecture must decide whether recipient-bound service authority is carried separately or whether per-hop identity assertions become audience-bound. It must also define the intended revocation window for already-issued tokens, principal/session disablement, role freshness and token lifetime. The current one-hour default and stateless verification are evidence to evaluate, not accepted target policy. See interaction inventory section 22.


Further source evidence: the current erp2 typed envelope permits only human and integration principals; it is not a generic service-principal token. The verifier does not require jti presence (although issuance creates one) and does not query current user/session status or a revocation list. The generic Leasing middleware reconstructs role/application-access claims from the signed token. This leaves role freshness and principal disablement semantics tied to the token's validity window unless another receiver control intervenes. The completed #939 erp1 retirement is separate and is not reopened by this current erp2 review. See inventory section 22.


## Key-source finding: current HMAC domains may share a secret

Source review found that shared identity uses options.identitySecret, then ENTRY_IDENTITY_SECRET, then a deterministic application-derived fallback. First-party dispatch uses an explicit override, then ENTRY_INTERNAL_DISPATCH_SECRET, then ENTRY_IDENTITY_SECRET, then a process-local random fallback. Thus, when only ENTRY_IDENTITY_SECRET is configured, the erp2 and module-dispatch HMAC mechanisms share the same secret; when neither is configured, their fallback behaviours differ and dispatch proof may be process-local. This is not evidence of the deployed environment values.

The target design must require explicit production secret provisioning, separate cryptographic key domains, service/module key isolation where justified, key identifiers, rotation overlap and compromise response. No fallback secret may silently become a production trust root. See inventory section 23.

## Additional source finding — Books→Leasing remote query and key fallback

The Books→Leasing remote reconciliation path in `src/app.js::fetchSubledgerBalances` forwards incoming `Authorization` and `Cookie` headers to a configured trusted Leasing URL; #1104 must define the exact caller/delegation/audience semantics for that path. Separately, the `erp2` signer fallback described above must be removed from production trust. Both are source findings only; deployment environment values and runtime behaviour remain unverified.

**Implementation update (#1104/#1132):** production `erp2` and module-dispatch key provisioning now fail closed on missing, weak, source-known and shared material; `src/index.js` calls `assertProductionSecretProvisioning()`, and #1132 added configuration API secret rejection/redaction plus installer generation of missing identity/dispatch secrets. See [Configuration and Secret Management Architecture](../specs/configuration-and-secret-management-architecture.md) and [ADR-0042](0042-configuration-and-secret-management-architecture.md).
