# Configuration and Secret Management Architecture

- **Status:** Implemented and verified (architecture plus alpha conformance controls)
- **Tracks:** [#1132](https://github.com/chrissherlock/entry/issues/1132)
- **Decision record:** [ADR-0042](../adr/0042-configuration-and-secret-management-architecture.md)
- **Security baseline:** [Cross-Module Security Architecture](cross-module-security-architecture.md), [Trusted First-Party Module-Posting Authority](trusted-module-posting-authority.md), [ADR-0028](../adr/0028-cross-module-service-authentication-and-credential-lifecycle.md)

## 1. Scope and principles

This specification classifies every Entry configuration and secret class, assigns one authoritative owner and storage path, defines secret lifecycle and runtime consumption, and records the decision not to introduce a central configuration service, external secrets vault or provider credential broker for the single-host alpha deployment.

Principles:

1. Non-secret module preferences remain module-owned; centralisation is not assumed.
2. Deployment policy is not tenant-editable; secrets are not deployment JSON.
3. Generic configuration APIs reject secret-like keys/values and redact legacy secret-like rows.
4. Production secret provisioning fails closed; no deterministic or process-local fallback becomes a production trust root.
5. #1104 owns authentication, delegation and cryptographic key-domain lifecycle; this specification adopts those decisions without replacing them.
6. Future external providers require an approved credential broker or #1104 credential-lifecycle design before storing provider secrets.

## 2. Source-backed inventory and classification (AC-01.1)

| Class | Current source / owner | Permitted storage and scope | Access / consumers | Secret? | Lifecycle / controls |
|---|---|---|---|---|---|
| Deployment/host policy | `scripts/read-deployment-config.mjs`, `scripts/write-deployment-config.mjs`, root-owned `/etc/entry/entry.json` | Strict versioned JSON; no secrets; installation/service/storage/runtime paths, host, port, env mode | Installer, launchers and service generator | No | Root/owner protected, atomic writes, schema migration/rollback, backups include config |
| Platform-wide runtime env | `scripts/load-entry-environment.sh`, `scripts/start-entry.sh`, inherited service-manager env, private `.env`/`/etc/entry/entry.env` | Private env file (0600 user, 0640 root:service-group system) or service-manager environment; never client-writable | `src/index.js`, `src/runtime.js`, shared packages | Mixed — non-secret flags plus secret roots | Installer generates missing secrets once and preserves existing values; file ownership/mode enforced; no values printed |
| Tenant/ERP governance settings | Catalog `catalog_settings`, tenant databases and settings services | Tenant-local SQLite state and services; deployment JSON is not a tenant input | Authorized tenant/Catalog administrators through domain services | No (except protected Catalog signing columns below) | Tenant isolation, admin duty/role, audit and backup protection |
| Module-local non-secret config | `packages/shared-config/index.js::app_config`, mounted by Leasing, Loans, Stock, Payroll and legacy Leases | Per-module SQLite `app_config`, optionally allow-listed keys; defaults merged on read | Module `/api/v1/config` and internal module code | No — secret names/values forbidden | `saveLocalConfig` rejects secrets with `400 CONFIG_SECRET_FORBIDDEN`; reads redact legacy secret-like rows; DB boundary enforces module/tenant isolation |
| Platform identity signing key | `ENTRY_IDENTITY_SECRET`, `packages/shared-identity/index.js::resolveIdentitySigningSecret` | Exclusive production env secret, 32+ random bytes; never source/config table/API | Shared identity issuer/verifier (`erp2` context assertions) | Yes | Distinct from dispatch key; production fails closed when missing/weak/source-known; coordinated rotation/revocation per #1104 |
| Module-dispatch HMAC key | `ENTRY_INTERNAL_DISPATCH_SECRET`, `packages/shared-config/trusted-url.js::getDispatchSecret` | Exclusive production env secret, 32+ random bytes; never browser/module config/logs | First-party dispatchers and Books/module receivers | Yes | Distinct key domain; production startup rejects missing/weak/shared; shared internal secret isolated in trusted server TCB; rotation coordinated restart until key-id overlap is added by #1104 |
| Catalog change-package signing key | `catalog_settings.package_signing_secret`, `src/models/catalog/catalog.js` | Protected Catalog SQLite DB, root/owner filesystem protection | Catalog promotion/package verification | Yes | Generated persistently; never exposed by generic config API/change-package JSON; backups protected and restore verified; rotation/compromise handling per #1104 |
| Catalog path-claim HMAC key | `catalog_settings.path_claim_hmac_secret`, `src/models/catalog/path-claims-schema.js`, `path-reservations.js` | Protected Catalog SQLite DB | Durable path-claim reservation integrity | Yes | Persistent random material; protected backup/restore; no generic config exposure |
| Tenant service tokens / integration credentials | `src/models/auth/auth.js`, tenant integration/token services (#1104) | Hashed credential records in owning tenant identity store; raw secret shown once; distinct principal/token lifecycle | Authorized API clients/integrations with explicit scope/revocation | Yes | #1104 credential lifecycle; never stored in outbox/audit/config; expiry/revocation/issuance controlled by owning service |
| Ephemeral/process runtime values | Request context, trace IDs, temporary reservations, test-only process fallback | Process memory only, non-production/test isolated | Runtime handlers | No durable secret | Cannot become production trust root; no cross-process verification dependency |
| Future provider credentials | Not implemented for real external bank/payroll/ATO/payment/storage adapters | No storage approved yet | Future provider adapter through #1104 service/integration identity or approved broker | Yes | Deferred: separate ADR/broker design required before implementation; forbidden in `app_config`, deployment JSON, logs, browser config, outbox or audit |

Existing trusted URL allowlists (`assertTrustedServiceUrl`, `resolveTrustedErpBooksBaseUrl`, `resolveTrustedTreasuryBaseUrl`) are deployment-owned platform configuration, never caller-provided destinations.

## 3. Authority and storage decisions (AC-02.1)

- **Shared configuration service:** NOT introduced for alpha. Module-local non-secret settings remain module-owned with fail-closed secret guards; deployment/runtime configuration remains deployment-owned. A future shared config service requires a new ADR showing a real cross-module/host requirement.
- **External secrets vault:** NOT introduced for alpha. Production secrets are provisioned through private runtime env files/service-manager environment, protected by OS ownership/mode, startup validation and operator procedures. Multi-process/multi-host deployment triggers a new vault/secret-distribution decision.
- **Provider credential broker:** NOT implemented before a real provider exists. The future boundary is a narrowly scoped broker or #1104-approved integration credential service; no ad-hoc secret table/API is permitted in the interim.
- **Key domains:** Identity signing and module-dispatch HMAC use distinct production secrets. Catalogue change-package/path-claim keys are separate Catalog-internal domains. Tenant tokens and integration credentials use their owning identity lifecycle.
- **Tenant/module isolation:** Every module `app_config` lives in its own tenant/module SQLite database; no generic endpoint can read another module or tenant database. Deployment settings are unavailable to tenant users. Raw secrets never cross module boundaries via config APIs.

## 4. Secret lifecycle contract (AC-03.1)

| Phase | Requirement |
|---|---|
| Provisioning | High-entropy generation or operator provisioning; production requires distinct identity and dispatch secrets of at least 32 bytes/64 hex chars equivalent; alpha installer generates missing values atomically in the private env file and preserves existing secrets. |
| Storage/protection | Private env file ownership/modes enforced; Catalog signing keys inside protected Catalog DB/backup; never in source control, deployment JSON, module `app_config`, browser storage, change-package exports, logs, traces, API errors or outbox/audit payloads. |
| Access/least privilege | Server processes read only their required env variables; module/tenant endpoints expose non-secret allow-listed config only; secret-material consumers are limited to owning shared services; no generic mutation route can inject secrets. |
| Rotation | Current shared env keys use coordinated restart because no key-id/overlap protocol exists; rotation must be atomic across processes. Catalog keys rotate through controlled maintenance/backup; future overlap/key-id design remains #1104. |
| Expiry/revocation | #1104 owns token/credential expiry/revocation; identity/dispatch keys are revoked by rotating deployed secret material and restarting all consumers; compromised Catalog keys require rotation plus backup/integrity review. |
| Compromise response | Stop affected service, replace secret/key domain material, reject old proofs/tokens, inspect audit/diagnostics/outbox for misuse, restore/verify backups where integrity is uncertain and document the incident. |
| Backup/recovery | Deployment backups include protected deployment config and runtime env file with restrictive access; Catalog backups contain signing columns and must remain protected like the Catalog database; restoration verifies permissions/integrity before service start. Secrets are never written into ordinary tenant backup logs or reports. |
| Audit | Record lifecycle events for config changes/deliveries/security decisions through owning services without recording raw secret values; include stable key identifiers only where #1104 defines them. |

## 5. Runtime consumption and fail-closed rules (AC-03.2 / AC-04.1)

1. `assertProductionSecretProvisioning()` runs in `src/index.js` before Catalog open/migration. In production it requires non-empty distinct 32+ character `ENTRY_IDENTITY_SECRET` and `ENTRY_INTERNAL_DISPATCH_SECRET`, rejects source-known deterministic fallback material and fails startup.
2. `resolveIdentitySigningSecret()` and `getDispatchSecret()` reject missing/weak/source-known/shared material in production. Non-production/test fallback remains explicit and isolated from production trust.
3. `saveLocalConfig()`/`PUT /api/v1/config` reject secret-like keys (`password`, `secret`, `token`, `apiKey`, `privateKey`, `credential`, `authorization`, `cookie`, signing/HMAC keys and variants including camelCase/separators/nested objects) and credential/private-key/JWT/Bearer/`ent_`/provider-key values with `400 CONFIG_SECRET_FORBIDDEN`; no row is written.
4. `getLocalConfig()`/`GET /api/v1/config` redacts legacy secret-like keys and values as `[REDACTED]` and never returns raw material.
5. Cross-module/cross-tenant config isolation follows separate module/tenant database handles; tests prove module A cannot read module B or tenant DB state.
6. Browser/API/log/trace/outbox/audit protection: diagnostics and security denials return stable codes without secret contents; outbox/audit contracts forbid reusable secrets/private keys.

## 6. Alpha deployment and installer reconciliation (AC-04.2)

The installer invokes `scripts/update-env-file.mjs` with `--generate-secret ENTRY_IDENTITY_SECRET --generate-secret ENTRY_INTERNAL_DISPATCH_SECRET`. Missing keys are generated as distinct 32-byte hex secrets; existing keys or inherited service-manager values are preserved; values are never printed. The env file remains private (`0600` user mode, `0640` root:service-group system mode). Deployment JSON remains secret-free. Existing single-Mac alpha installs gain missing secrets automatically on the next installer run and fail closed rather than falling back if launched in production without them.

## 7. Tests and diagnostics (AC-04.3)

- `packages/shared-config`/module endpoint tests: secret key/value rejection, nested secret rejection, legacy redaction, module/tenant isolation, allowed non-secret round trip.
- Startup/security tests: missing/weak/source-known/shared production secrets fail; distinct high-entropy secrets pass; non-production fallback isolated.
- Launcher/installer tests: generated missing secrets distinct and private, existing preserved, stdout redaction, symlink/permission protections retained.
- Registry/catalogue/docs reconciliation: ADR-0042, security architecture, trusted posting authority, catalogue and deployment docs align with implemented behavior.
