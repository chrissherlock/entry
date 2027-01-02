# ADR-0042: Configuration and Secret Management Architecture

- **Status:** Accepted
- **Date:** 2027-01-03
- **Tracks:** [#1132](https://github.com/chrissherlock/entry/issues/1132)
- **Builds on:** [ADR-0028](0028-cross-module-service-authentication-and-credential-lifecycle.md), [ADR-0029](0029-cross-module-delegation-and-producer-grants.md), [ADR-0030](0030-cross-module-policy-governance-and-receiver-enforcement.md), [ADR-0031](0031-cross-module-security-envelope-and-transport-convergence.md), [ADR-0032](0032-consolidate-cross-module-security-mechanisms.md), [ADR-0036](0036-module-scoped-permission-isolation-and-inter-module-trust.md)
- **Companion specification:** [Configuration and Secret Management Architecture](../specs/configuration-and-secret-management-architecture.md)

## Context

Entry uses several distinct configuration and credential mechanisms: deployment JSON and private environment files, module-local SQLite `app_config` tables, Catalog signing material in `catalog_settings`, shared identity `erp2` signing, first-party module-dispatch HMAC, tenant service tokens and managed integration credentials. These mechanisms have different owners, scopes and lifecycles.

Module-local non-secret settings must remain possible. Deployment policy must remain separate from tenant-editable data. Secret material must never be stored in generic module preference tables or returned by generic configuration APIs. #1104 owns service authentication, delegation and key-domain lifecycle; this decision defines the broader configuration taxonomy and shared-capability boundary.

## Decision

1. Classify configuration as deployment/host, platform-wide runtime, tenant/ERP-governed, module-local non-secret, integration/provider or ephemeral runtime. Every class has one authoritative owner, storage mechanism, access path and lifecycle recorded in the companion specification.
2. Keep module-owned business settings in each module SQLite database when they are non-secret, allow-listed and subject to normal module authorization. Generic `/api/v1/config` endpoints reject secret-like keys and credential/private-key values fail-closed with `400 CONFIG_SECRET_FORBIDDEN`. Reads redact legacy secret-like rows.
3. Keep deployment-owned policy in root-owned deployment JSON. Keep secrets only in the private runtime environment file (or a future approved external secret facility), never in deployment JSON, browser config, logs, traces, API responses, outbox records, audit records or module preference tables.
4. Do not introduce a central configuration service, external secrets vault or provider credential broker for the single-Mac/single-host alpha deployment. Existing governed mechanisms remain authoritative. This is a deliberate non-centralisation decision, not a claim that one database is automatically safer.
5. Future shared configuration service, secrets manager or credential broker adoption requires a new accepted ADR with threat model, deployment topology, backup/recovery and migration plan. Real external provider adapters must use #1104-approved service/integration credential lifecycle or an approved broker; they must not store provider secrets in `app_config`, deployment JSON or change packages.
6. Adopt ADR-0028 key-domain separation: production requires distinct high-entropy `ENTRY_IDENTITY_SECRET` and `ENTRY_INTERNAL_DISPATCH_SECRET`. Startup fails closed on missing, short, source-known/deterministic or shared material. Non-production/test fallbacks must remain explicit and isolated from production.
7. Preserve the alpha installer workflow by generating distinct random identity/dispatch secrets when absent, preserving existing operator values, storing the runtime environment file with private permissions and never printing secret values.
8. Define a common lifecycle for every secret class: provisioning, least-privilege access, protection at rest/in transit, bounded rotation with coordinated restart where overlap is unsupported, expiry/revocation, compromise response, backup/recovery and audit. Catalog signing and path-claim keys remain protected Catalog database state included in protected backups with restrictive permissions and restoration verification.
9. Runtime consumption is server-side only. Modules read only their own non-secret config and receive externally provisioned secret material through approved environment/process or #1104 credential services. Credentials must not cross module or tenant boundaries through generic config APIs.

## Alternatives considered

- **Central configuration service for all settings:** rejected for alpha. It adds availability, authorization and migration complexity without proving a current need; module-local non-secret config already has clear ownership.
- **External secrets vault immediately:** rejected for alpha. Single-host deployment already has private environment files; introducing a vault before multi-process/host requirements exist adds infrastructure without evidence.
- **Provider credential broker now:** deferred until a real external provider requires it. The architecture defines the entry criteria and rejects ad-hoc credential storage in the meantime.
- **One shared secret for identity and dispatch:** rejected by ADR-0028. Separate key domains and fail-closed production provisioning are mandatory.

## Consequences

- Generic module config endpoints remain available only for non-secret allow-listed settings and redact legacy secret-like values.
- Production startup fails before opening Catalog if required identity/dispatch secrets are missing, weak, source-known or shared.
- The installer creates missing secrets once and preserves existing secrets across upgrades.
- Real external providers require a separately approved credential-broker or #1104 credential-lifecycle implementation before integration work.
- Secrets remain excluded from generic API, browser, log/trace and outbox/audit exposure.
