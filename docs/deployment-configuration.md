# Entry Deployment Configuration

## Status and scope

This document defines the deployment-configuration direction for system-wide Entry installations. The implementation is tracked by [#762 — Introduce a versioned deployment configuration contract](https://github.com/chrissherlock/entry/issues/762), with legacy data migration tracked by [#761](https://github.com/chrissherlock/entry/issues/761).

The deployment configuration is separate from application runtime configuration. It describes how Entry is installed and operated; it is not a replacement for application settings or a place to store secrets.

## Authoritative system-wide configuration

The authoritative system-wide deployment file is:

    /etc/entry/entry.json

It is outside the release checkout and is owned by root, with read access for administrators and the installer/service tooling as required. The Entry service account must not be able to modify it. The parent directory must also be protected against replacement by the service account.

The file uses version 1 of a strict JSON format. The default runtime environment file is `/etc/entry/entry.env`; it contains application runtime settings and secrets and is kept separate from deployment JSON. The exact schema is checked in at [deploy/entry-deployment.schema.json](../deploy/entry-deployment.schema.json), with a starting example at [deploy/entry-deployment.example.json](../deploy/entry-deployment.example.json). Unknown keys are rejected so spelling mistakes cannot silently change deployment behaviour; unsupported versions, malformed values and unsafe paths fail closed with actionable diagnostics. The example's service user/group are illustrative and must be populated with the actual service identity selected by the installer/operator.

## Configuration responsibilities

The deployment configuration will own deployment policy such as:

- installation mode and stable installation/release roots;
- release strategy;
- service manager, service user and service group;
- persistent data directory;
- runtime environment-file location;
- backup directory;
- runtime bind address, port and environment mode.

The persistent-data default for a new system-wide installation is /var/lib/entry. The release checkout remains a separate, protected, root-owned tree. The service account receives write access only to explicitly provisioned persistent state and other narrowly scoped writable paths.

Secrets and application-specific runtime settings remain in the runtime environment file or an approved secret-management facility. They must not be copied into deployment JSON, module `app_config` tables or generic config APIs. Production startup fails closed unless distinct high-entropy `ENTRY_IDENTITY_SECRET` and `ENTRY_INTERNAL_DISPATCH_SECRET` values are provisioned; the installer generates missing values once into the private environment file, preserves existing operator secrets and never prints them. Backups that contain the environment file or Catalog signing material must remain protected at the same or stricter access level as the originals. See [Configuration and Secret Management Architecture](specs/configuration-and-secret-management-architecture.md) and [ADR-0042](adr/0042-configuration-and-secret-management-architecture.md).

## Precedence and compatibility

The version-1 top-level shape is:

- `version`: schema version (`1`).
- `installation`: `mode`, `root`, and `releaseStrategy` (`in-place` in schema version 1; versioned releases require a later schema/implementation).
- `service`: `user`, `group`, and `manager` (`systemd`).
- `storage`: absolute `dataDirectory`, `environmentFile`, and `backupDirectory` paths.
- `runtime`: `host`, `port`, and `nodeEnvironment` (`production`, `development`, or `test`).

The shared reader is [scripts/read-deployment-config.mjs](../scripts/read-deployment-config.mjs). It exports `createDefaultDeploymentConfig`, `validateDeploymentConfig`, and `readDeploymentConfig`. The reader rejects symlinked/non-regular config files and parent directories, group/other-writable files/directories and (when requested by a system-wide caller) files/directories not owned by root. It parses JSON without evaluating shell content and returns a normalized frozen object. The atomic bootstrap/update helper is [scripts/write-deployment-config.mjs](../scripts/write-deployment-config.mjs); it imports legacy non-secret settings once, preserves existing config values unless explicit overrides are supplied, and provisions the configured runtime environment file. Run focused tests with `node --test test/scripts/read-deployment-config.test.js test/scripts/write-deployment-config.test.js test/scripts/read-env-file.test.js`.

The target precedence is:

1. A validated existing deployment configuration.
2. Explicit command-line overrides supplied for the current operation; settings intended to persist are written back deliberately and atomically.
3. A one-time import of the existing DATA_DIR setting when creating the deployment configuration for an existing installation.
4. The documented system-wide defaults, including /var/lib/entry.

Existing developer/non-system-wide installations retain their existing application default unless an operator explicitly changes deployment mode or migrates the installation.

An existing explicit external data path must not be relocated or recursively re-owned. A legacy system-wide installation using <install-root>/src/data must not be silently redirected to an empty new directory. The installer must detect that state before updating code or dependencies and require the documented explicit migration.

## One validated source for generated configuration

The installer validates an existing deployment config before Git/npm update operations and bootstraps/updates the persistent config before npm lifecycle scripts. It imports legacy `DATA_DIR` and the non-secret runtime values `HOST`, `PORT` and `NODE_ENV` only when bootstrapping. The installer writes the configured runtime environment file separately and preserves existing deployment settings unless the operator explicitly overrides them. It refuses a data-directory change on an existing config unless the dedicated migration workflow has verified and applied that change.

The systemd service generator and runtime launcher now consume the same validated config. Service identity, runtime environment file, data directory, host, port and Node environment are derived from it. The launcher sources the configured runtime environment file for secrets and application-specific settings, then re-applies the deployment-owned values so stale runtime-file entries cannot override deployment policy. The same data directory is used for the application's `DATA_DIR` and systemd `ReadWritePaths`. See the detailed [service generation and runtime launcher documentation](deployment-scripts.md#system-wide-installation-lifecycle).

The validated effective data directory is propagated consistently to:

- application runtime DATA_DIR;
- persistent-directory provisioning and access checks;
- systemd ReadWritePaths;
- backup and migration tooling.

The generated systemd unit and runtime environment must agree on the same absolute path. The service installer validates the configured environment file and checks it is readable by the configured service identity before activation. Systemd path/value escaping handles spaces, quotes, backslashes and percent specifiers. An explicit service-installer `--data-dir` is accepted only when it matches the persisted config; it cannot silently change storage.

## Configuration lifecycle

- First installation creates the deployment config with restrictive ownership and permissions.
- Re-running an installer reads the existing config and preserves unspecified operator settings.
- Explicit overrides are validated and applied deliberately; they must not reset unrelated values. An ordinary installer invocation must not change an already-configured data directory; use the explicit verified migration workflow for that operation.
- Schema upgrades are explicit, versioned and tested. Use `scripts/migrate-deployment-config.mjs` for dry-run/report and backup-verified atomic application; the current v1 schema is a no-op because no upgrade step is registered yet. The installer only invokes an upgrade when `--system --migrate-config` is explicitly supplied.
- Configuration writes use a safe atomic replacement strategy and reject symlinked or non-regular config paths.
- Before changing deployment config, tools validate the complete proposed configuration and report the effective changes without exposing secrets.
- Backups include the deployment config and runtime environment file, with secrets protected appropriately.

## Existing installation migration

Migration from the legacy system-wide data location is a separate, explicit operation. It must stop the service, refuse ambiguous or conflicting destinations, copy rather than destructively move data, verify copied content, update deployment and runtime configuration only after verification, regenerate the service unit, and retain the original data for operator rollback. Failure must leave the original source untouched and avoid starting Entry against a partially migrated destination.

See [#761](https://github.com/chrissherlock/entry/issues/761) for the full migration and recovery requirements. The non-destructive filesystem copy component is implemented in [`scripts/copy-legacy-data.mjs`](../scripts/copy-legacy-data.mjs): it accepts only the exact legacy `<install-root>/src/data` source, refuses symlinks/special entries/destination collisions, produces a SHA-256 manifest, copies SQLite files and sidecars as opaque files, and preserves the source. It is deliberately only a copy engine; it does not stop the service or change configuration. The config-schema migration API (`migrateDeploymentConfig` / `planDeploymentConfigMigration`) is shared with the higher-level workflow, but schema migration does not move application data. Do not treat the data migration as complete until #761's service/config orchestration, rollback and readiness checks are implemented and verified.

## Listener host and port

The validated runtime configuration is authoritative for the listener. `PORT` defaults to `3000` when omitted and accepts decimal integers from `0` through `65535`. Port `0` is supported in every runtime mode and asks the operating system to assign an available ephemeral port; startup output reports the actual bound port. An explicitly empty, signed, fractional, non-numeric or out-of-range value is rejected. `HOST` is optional; when omitted, Node.js uses its default unspecified address. When supplied, it must be an IP address or DNS hostname without a scheme or port. The validated host and port are passed directly to the listener.

## Platform-administration endpoint separation

For multi-database Catalog mode, configure a separately addressable platform-administration hostname:

- `ENTRY_CATALOG_ADMIN_HOST` — platform-administration hostname (no scheme, port or path, e.g. `admin.entry.example`). When configured, Catalog Administrator sign-in/setup and `/api/v1/catalog/*` routes are served only on this host through `/platform-admin` and `/api/v1/platform-admin/auth/*`. The tenant endpoint rejects these routes, and the platform host rejects tenant application routes and assets.
- `ENTRY_TENANT_HOST` — optional tenant hostname. When both hostnames are configured, requests carrying any other Host value fail closed with HTTP 421 (`MISDIRECTED_REQUEST`). `ENTRY_TENANT_HOST` requires `ENTRY_CATALOG_ADMIN_HOST`.

Both values are validated at startup as bare hostnames; schemes, ports, paths and invalid characters are rejected, and the two hostnames must differ. In production multi-database mode, platform-admin paths fail closed with HTTP 503 (`CATALOG_ADMIN_ENDPOINT_NOT_CONFIGURED`) when `ENTRY_CATALOG_ADMIN_HOST` is absent. In loopback development/test mode only, a shared loopback host may exercise the legacy combined routes for compatibility; this fallback is not available in production.

Terminate TLS at a trusted reverse proxy/edge for both hostnames, preserve the original Host header, and route each hostname to the intended listener/boundary. `ENTRY_CATALOG_ADMIN_HOST` separation is a routing and session-authority boundary, not network privacy: assess private ingress, VPN or IP allowlisting explicitly. Document break-glass access and backup/restore procedures for the platform endpoint. See `docs/adr/0039-platform-admin-authentication-endpoint-separation.md`.

## Runtime mode and security opt-outs
`ENTRY_TRUST_PROXY` defaults to `false`. Supported values are `true` or `false`, an integer hop count from 0 to 255, or a comma-separated list of IP addresses, CIDR subnets, and Express proxy-addr aliases `loopback`, `linklocal`, and `uniquelocal`. IP/CIDR entries are validated before the server starts. Empty entries, hostnames, wildcard `*`, malformed addresses, and out-of-range prefixes are rejected. Use the narrowest trusted proxy addresses or hop count that matches the actual network topology. Setting `true` trusts forwarded headers from any source and emits a startup warning; broad network ranges also emit a warning. The validated value is passed directly to Express rather than being reparsed by the application.


`NODE_ENV` accepts only `development`, `test`, or `production` (case-insensitive, with surrounding whitespace ignored). If it is absent, the application defaults to `development`; an explicitly empty or unknown value is a startup configuration error. Production launchers set `NODE_ENV=production` through the validated deployment configuration.

`ENTRY_DISABLE_RATE_LIMIT` and `ENTRY_DISABLE_AUTH_LOCKOUT` are development/test-only diagnostic overrides. Their accepted boolean values are `1`/`0`, `true`/`false`, `yes`/`no`, and `on`/`off` (case-insensitive, surrounding whitespace ignored). An absent setting means disabled. Empty or unrecognised values fail startup validation. Enabling either bypass in production is rejected. The validated typed values are passed to application construction; the Express application does not independently reinterpret these environment variables.

Do not set either bypass in a production runtime environment file. Rate limiting and authentication lockout are production security controls, not routine tuning switches.

## Password policy ownership

Password policy is application state, not deployment configuration. The retired `ENTRY_MIN_PASSWORD_LENGTH` environment variable is not a supported runtime setting and is ignored. For each bookkeeping system, the authoritative minimum password length is the persisted **Settings → Security & Password Hardening** value (8–64 characters); it applies to that system's Books users and is managed independently per system. Catalog Administrator password operations retain their own application policy, and first-run Catalog Administrator setup requires at least 10 characters. Do not attempt to set a deployment-wide password minimum through the runtime environment file.

## Script documentation requirement

Every script introduced or changed to read, validate, write, migrate or consume deployment configuration must have a corresponding entry in Deployment Scripts and System-wide Installation. Its documentation must state its purpose, invocation, inputs/outputs, permissions, failure behaviour, security assumptions and focused tests. Script changes without corresponding documentation are incomplete.

## Related documentation and work

- Deployment Scripts and System-wide Installation (deployment-scripts.md), including the `migrate-deployment-config.mjs` CLI and rollback procedure
- Installation guide (../INSTALL.md)
- #760 — Move the system-wide default data directory outside the protected release tree
- #762 — Introduce a versioned deployment configuration contract
- #761 — Provide a safe, explicit migration from the legacy system-wide data directory

- #766 — Add explicit versioned deployment configuration upgrade path
