# Deployment scripts and system-wide installation

This page describes the operational responsibilities and security boundaries of Entry's deployment scripts. It complements the command examples in [Installing & Deploying Entry](../INSTALL.md). The target system-wide deployment configuration architecture is specified in [Entry Deployment Configuration](deployment-configuration.md).

## Deployment configuration

System-wide deployment policy is stored in the versioned, root-owned configuration at `/etc/entry/entry.json`. The installer now validates an existing file before Git/npm updates and bootstraps or updates it before npm lifecycle scripts. See [Entry Deployment Configuration](deployment-configuration.md) for the schema contract, precedence, ownership, lifecycle and migration design. The implementation is tracked by [#762](https://github.com/chrissherlock/entry/issues/762); the existing-installation data migration is tracked by [#761](https://github.com/chrissherlock/entry/issues/761). Do not add new independent deployment defaults to individual scripts: scripts must consume the shared validated configuration reader.

## Script responsibilities

| Script | Responsibility | Typical use |
|---|---|---|
| [`install-entry.sh`](../scripts/install-entry.sh) | Main installer/updater. Checks prerequisites, clones or updates the repository, installs npm dependencies, updates `.env`, and invokes the service installer. | Run for a new installation or to update an existing installation. |
| [`install-service.sh`](../scripts/install-service.sh) | Installs, manages, or removes the operating-system startup service (launchd on macOS; systemd on Linux). In system-wide mode it validates `/etc/entry/entry.json` and derives service identity, runtime settings, environment-file path and the sandbox data path from that single config. | Usually invoked by `install-entry.sh`; can also be run directly for service management. |
| [`load-entry-environment.sh`](../scripts/load-entry-environment.sh) | Shared shell-compatible environment-file loader. Inherited/service-manager values override file values; local runtime-mode state controls `NODE_ENV` only when it was not explicitly supplied; system-wide settings are reapplied by the canonical launcher. Rejects symlinked/non-regular files and never imports service-manager-owned metadata from `.env`. | Sourced by `start-entry.sh` and `entry-ctl.sh`; do not execute directly. |
| [`dev-entry.sh`](../scripts/dev-entry.sh) | Development watch-mode launcher. Loads the shared runtime environment file and selected `NODE_BIN`, then deliberately forces development mode and the development-only reset opt-in before starting Node watch mode. | Invoked by `npm run dev`; do not use as a production service launcher. |
| [`run-entry.sh`](../scripts/run-entry.sh) | Compatibility wrapper used by `npm start`; delegates to `start-entry.sh` so it has no separate configuration precedence or runtime-mode implementation. | Invoked by `npm start` and standalone `entry-ctl.sh` process management. |
| [`start-entry.sh`](../scripts/start-entry.sh) | Canonical foreground launcher for launchd/systemd and direct use. Loads the shared runtime configuration, validates the selected Node executable, reapplies system-wide deployment-owned values, and then execs the server. | Used by launchd/systemd, `npm start` through `run-entry.sh`, and operator troubleshooting. |
| [`entry-ctl.sh`](../scripts/entry-ctl.sh) | Controls Entry through an installed launchd LaunchAgent or systemd user/system unit when present; otherwise manages a standalone process with a PID file. It resolves the same runtime settings for health checks and follows the active service-manager logs. | `scripts/entry-ctl.sh <start|stop|restart|status|logs>`. |
| [`verify-system-service-access.mjs`](../scripts/verify-system-service-access.mjs) | Verifies service-user traversal, launcher read/execute access, package/dependency access, runtime environment readability, and create/remove access in persistent state before unit installation or activation. Dry-run reports identity and paths without probing or changing files. | Internal final preflight called by `install-service.sh --system`. |
| [`verify-macos-data-path-trust.mjs`](../scripts/verify-macos-data-path-trust.mjs) | Read-only macOS user-mode DATA_DIR trust verifier. Checks every existing path component for ownership, POSIX write bits, symlinks/non-directories, macOS ACL grants and effective access. | Invoked by `install-entry.sh` before runtime environment/dependency changes and again by direct `install-service.sh` before LaunchAgent filesystem changes or activation. Can also be run manually; see the macOS policy below. |
| [`inventory-catalog-paths.mjs`](../scripts/inventory-catalog-paths.mjs) | Strictly read-only Catalog tenant path inventory. Enumerates system, attachment, ERP and satellite/module path claims, sidecars, ownership and filesystem objects; reports collisions, symlinks, missing targets and orphans. | Run manually before any legacy path-reservation migration; see [Catalog path inventory](catalog-path-inventory.md). It opens catalog.db read-only and never repairs or moves paths. |
| [`validate-system-install-path.mjs`](../scripts/validate-system-install-path.mjs) | Validates every existing ancestor of a system-wide installation path before clone/update. Requires real root-owned directories with no group/other write access and confirms traversal as the configured service identity; does not create or modify ancestors. | Internal preflight called by `install-entry.sh` before any filesystem mutation. The immediate install parent must already exist. |
| [`secure-system-install-tree.sh`](../scripts/secure-system-install-tree.sh) | Applies the release-tree owner/group/mode contract to a newly cloned system-wide installation. | Internal helper called by `install-entry.sh`; do not run against an existing operator-managed checkout. |
| [`provision-system-data-dir.mjs`](../scripts/provision-system-data-dir.mjs) | Creates and verifies only the managed `/var/lib/entry` directory as `root:<service-group>` with mode `2770`; refuses to repair existing directories with unexpected ownership or permissions and verifies service-user create/delete access. | Internal helper called by `install-entry.sh` before npm installation and systemd activation; never use it for an operator-supplied external path. |
| [`validate-external-data-dir.mjs`](../scripts/validate-external-data-dir.mjs) | Validates external path components and service-user traversal/read/write/create/delete access without changing ownership, modes or contents; rejects symlinks and reports missing-directory remediation. | Internal helper called by both installers for explicit external data paths; it never creates or modifies the operator-managed path. |
| [`update-env-file.mjs`](../scripts/update-env-file.mjs) | Updates selected `.env` keys while preserving unrelated operator configuration and using an atomic file replacement. | Invoked by `install-entry.sh`; normally not run directly. |
| [`read-env-file.mjs`](../scripts/read-env-file.mjs) | Strictly parses the limited legacy settings needed for deployment-config bootstrap and data-path resolution without executing `.env`; the installer can also request the quoted `NODE_BIN` value explicitly. This is separate from the runtime shell-compatible loader. | Internal helper for system-wide path resolution/bootstrap; never sources or evaluates `.env`. |
| [`resolve-data-dir.mjs`](../scripts/resolve-data-dir.mjs) | Transitional resolver for the current installer path; the system-wide deployment-config integration in #764/#765 will make the validated deployment config authoritative. | Internal helper; writes the resolved absolute path to standard output. |
| [`read-deployment-config.mjs`](../scripts/read-deployment-config.mjs) | Parses and validates versioned system-wide deployment JSON; rejects unknown keys, unsupported versions, unsafe paths, symlinked config/parent paths and writable config files/directories. | Shared reader for system-wide installer/service/migration tooling; invoked as `node scripts/read-deployment-config.mjs --file /etc/entry/entry.json --require-root-owner`. |
| [`write-deployment-config.mjs`](../scripts/write-deployment-config.mjs) | Creates or updates `/etc/entry/entry.json` atomically, imports legacy non-secret settings once, preserves existing operator values, and provisions the configured runtime environment file without copying secrets into deployment JSON. | Internal helper called by `install-entry.sh` before npm lifecycle scripts; direct invocation requires root and explicit service identity. |
| [`migrate-deployment-config.mjs`](../scripts/migrate-deployment-config.mjs) | Plans and explicitly applies sequential deployment-schema migrations; creates and verifies a protected backup before atomic replacement, and never changes persistent storage paths or reads the runtime environment file. | Dry-run with `--dry-run`; apply only with `--apply`. The installer invokes it only when the operator supplies `--system --migrate-config`. |
| [`copy-legacy-data.mjs`](../scripts/copy-legacy-data.mjs) | Inspects, copies and verifies the legacy `<install-root>/src/data` tree without following symlinks or deleting the source. Applies explicit service UID/GID ownership and restrictive modes; refuses destination collisions and special files. | Dry-run/report by default; use `--apply` only after reviewing the manifest. This is the copy engine for #761; it does not stop services or change configuration. |
| [`switch-deployment-storage.mjs`](../scripts/switch-deployment-storage.mjs) | Validates and transactionally switches deployment JSON and runtime environment storage paths after the copy engine verifies the destination; retains digest-verified backups and exposes rollback for later service-install/readiness failures. | Internal module imported by the explicit legacy data migration orchestrator; not a standalone storage-change command. |
| [`systemd-migration.mjs`](../scripts/systemd-migration.mjs) | Stops and verifies the system-wide service is inactive, renders the unit through the shared service installer, verifies identity and storage paths, safely replaces/restores the unit, and provides explicit start/readiness and rollback-restart operations. | Internal module for the explicit legacy data migration orchestrator. Unit installation never starts or enables the service; activation and rollback restart are separate explicit calls. |
| [`migrate-legacy-data.mjs`](../scripts/migrate-legacy-data.mjs) | Operator-facing legacy data migration workflow. Coordinates root/config preflight, verified copy, transactional config switch, systemd replacement, bounded readiness and rollback. | Dry-run/report by default; apply only with `--apply --confirm MOVE-ENTRY-DATA`. The exact legacy source is always `<installation.root>/src/data`; external paths are never inferred or migrated. |


## Runtime configuration and launch precedence

All supported server launchers use `scripts/load-entry-environment.sh` through `scripts/start-entry.sh`. `scripts/run-entry.sh` is a compatibility wrapper used by `npm start`; it no longer has a separate environment-loading implementation. The macOS LaunchAgent wrapper and both systemd units also execute `start-entry.sh`. `entry-ctl.sh` uses the same loader to calculate its health-check port and to publish the effective settings to launchd.

### Non-system-wide developer and user installations

For ordinary environment variables, precedence is:

1. Explicit inherited/service-manager environment (including values supplied by the invoking process).
2. The selected runtime environment file: `ENTRY_ENV_FILE`, or `<repository>/.env` when unset.
3. Built-in launcher defaults: `HOST=127.0.0.1`, `PORT=3000`, `NODE_ENV=production`.

The environment file is shell-compatible and evaluated in a child Bash process. Only values not already supplied by the parent/service manager are imported into the server process. A relative `ENTRY_ENV_FILE` path is resolved relative to the repository root. The variable selecting the file itself must be supplied by the inherited environment; a file cannot redirect its own loading. Symlinked and non-regular environment-file paths are rejected.

`ENTRY_ENV_FILE` may point outside the release/repository directory. The installer persists that path in the generated LaunchAgent plist or systemd unit; those service definitions contain the path, not the file's secret values. This is the recommended arrangement for versioned/immutable releases. Without an explicit path, developer installs retain the repository `.env` fallback. User-mode files are owned by the service user and must be private (mode `0600` or stricter); their parent directory must also be service-user-owned and not group/other-writable. The installer enforces file mode `0600`. System-wide files are owned by `root`, readable by the configured service group (mode `0640`), and live at the path recorded in `/etc/entry/entry.json`.

The local `.entry-runtime-mode` file is a deliberate exception for mode-managed settings. If the service manager has not explicitly supplied `NODE_ENV`, the mode file overrides `NODE_ENV` from the environment file and sets the local release/reset flags. If a service manager explicitly supplies `NODE_ENV`, that value wins over the mode file. Production always forces `ENTRY_ALLOW_DESTRUCTIVE_RESET=0`; the environment file cannot enable that flag. A missing mode file defaults to production. An invalid mode file fails startup.

The generated launchd and systemd *user* templates intentionally omit default `HOST`, `PORT` and `NODE_ENV` assignments. This allows `.env` and the local mode switch to work without a generated service default masking them. An operator may still set explicit values in a LaunchAgent plist or systemd drop-in; those inherited values take precedence as described above.

### System-wide systemd installations

The validated `/etc/entry/entry.json` deployment configuration is authoritative for `DATA_DIR`, `HOST`, `PORT` and `NODE_ENV`. The generated unit passes these values to `start-entry.sh`, which reapplies them after loading the protected `ENTRY_ENV_FILE`. The environment file supplies application-specific secrets and tuning values; it cannot override deployment-owned settings, logging metadata or system-wide mode. The local `.entry-runtime-mode` file is ignored, and destructive reset is forced off.

### Node.js and npm selection

`NODE_BIN` precedence is inherited environment, then the runtime environment file, then `node` found on `PATH`. The launcher validates the selected executable and places its directory first in the child `PATH`. The installer honours an inherited `NODE_BIN`, then a quoted `NODE_BIN` setting in the selected runtime environment file, then `node` from `PATH`. It invokes npm with that directory first in `PATH`, so npm's normal `/usr/bin/env node` launcher uses the same Node executable. An explicit `NPM_BIN` may select the npm script, but it does not change the Node executable used by its shebang.

Use `npm start`, `scripts/run-entry.sh`, `scripts/start-entry.sh` or the installed service manager for normal server startup. Direct `node src/index.js` invocation intentionally bypasses shell environment-file loading and is reserved for tests or explicitly configured process supervisors.

### Configuration-loader tests

Run:

```bash
node --test test/scripts/runtime-launch-configuration.test.js
node --test test/integration/runtime/dev-reset-and-runtime-mode.test.js
```

These tests cover inherited-versus-file precedence, runtime-mode exceptions, custom environment-file paths, symlink/invalid-mode rejection, the `npm start` wrapper, service-template defaults and Node/npm pairing.
 
## Service log destination contract

Application diagnostics use the same logging destination contract as the service definitions and process-control script. The logger writes structured records to stdout/stderr; it does not open `ENTRY_ERR_LOG` or `ENTRY_OUT_LOG` itself. The service manager or standalone launcher owns redirection.

| Execution mode | Destination metadata | Actual destination / operator command |
|---|---|---|
| macOS LaunchAgent | `ENTRY_LOG_MODE=file`, `ENTRY_LOG_MANAGER=launchd`, `ENTRY_ERR_LOG`, `ENTRY_OUT_LOG` from the rendered plist | launchd redirects stderr/stdout to the configured `__LOG_DIR__/entry.err.log` and `entry.out.log` files. |
| Linux user systemd | `ENTRY_LOG_MODE=journald`, `ENTRY_LOG_SCOPE=user`, `ENTRY_LOG_UNIT=entry.service` | `journalctl --user -u entry.service -f`. |
| Linux system-wide systemd | `ENTRY_LOG_MODE=journald`, `ENTRY_LOG_SCOPE=system`, `ENTRY_LOG_UNIT=entry.service` | `journalctl -u entry.service -f` (use `sudo` if the operator lacks journal access). |
| Standalone `entry-ctl.sh` process | `ENTRY_LOG_MODE=file`, `ENTRY_LOG_MANAGER=entry-ctl` and the exact output/error paths | macOS: `~/Library/Logs`; Linux: `${XDG_STATE_HOME:-$HOME/.local/state}/entry/logs`. The script creates the directory before launch and `entry-ctl.sh logs` tails both files. |
| Foreground/manual Node process | No service-manager logging mode | stdout/stderr of the terminal or process supervisor. Diagnostics deliberately do not invent a file path. |

The generated launchd plist and both systemd unit templates set their logging metadata explicitly. `start-entry.sh` preserves these service-manager-owned values when it sources the operator environment file, so a stale `.env` value cannot make diagnostics advertise a different destination. For systemd, the logger also recognises the standard `JOURNAL_STREAM`/`INVOCATION_ID` environment when explicit metadata is absent.

`ENTRY_ERR_LOG` and `ENTRY_OUT_LOG` are descriptive metadata supplied by launchd or `entry-ctl.sh`; they are not independent application file-output settings. Do not set them in `.env` to redirect the logger. To change managed file paths, change the launchd/standalone redirection configuration; systemd output remains in journald.

### Verification

- Focused resolver tests: `node --test test/unit/shared/system-logger-redaction.test.js`.
- Service-template, launcher and diagnostics-UI contract tests: `node --test test/scripts/service-log-destinations.test.js`.
- Systemd migration verification: `node --test test/scripts/systemd-migration.test.js`.
- Inspect rendered templates with `scripts/install-service.sh --dry-run` on the relevant platform.
- `scripts/entry-ctl.sh logs` uses `journalctl` when an Entry systemd unit is active and otherwise follows the standalone files; on macOS with the LaunchAgent plist present it follows the launchd files.

## Operator-managed external data-directory validation

An explicitly configured external `DATA_DIR` is never provisioned or repaired by the installer. Both the main installer and direct systemd service-installer path call `validate-external-data-dir.mjs` before service activation.

- Every existing path component must be a real directory; symbolic links are rejected, including symlinked ancestors.
- The helper runs access checks as the configured service user and group. Every parent must be traversable; the target must be readable, writable and traversable, and the service identity must be able to create and remove a temporary file.
- If the target does not exist, the helper inspects the nearest existing parent and checks whether the service identity can create a child there. It then stops and reports the exact missing path, nearest existing parent and required permissions. The installer does not create external directories.
- No `chown`, `chmod`, move, merge, deletion or content rewrite is performed on an external path.
- Paths containing spaces are passed as individual process arguments and are supported.

For a missing directory, create it explicitly as an operator, ensure the service identity can traverse every parent and has read/write/execute access to the target, then rerun installation. For an existing path, grant execute/traverse permission on every parent and read/write/execute permission on the data directory. The installer will fail before enabling systemd if these checks do not pass.

This behaviour is tracked by [#755](https://github.com/chrissherlock/entry/issues/755).

## System-wide default data-directory provisioning

A fresh system-wide installation uses the deployment config's managed default, `/var/lib/entry`. Before npm installation and before systemd service registration/activation, `install-entry.sh` invokes `provision-system-data-dir.mjs` for that exact path. The system-wide `install-service.sh` also invokes it as a final gate for direct service-installer calls, immediately before unit installation; dry-runs do not mutate the filesystem.

The provisioning contract is deliberately narrow:

- The directory is created as `root:<configured-service-group>` with mode `2770` (setgid, owner and service group read/write/traverse, no access for other users).
- The helper verifies that parent components are real root-owned directories and are not group/other-writable.
- It verifies the configured service identity by creating and removing a temporary file as that user/group.
- An existing directory is accepted only if it already has the expected owner, group and exact mode. The helper does not recursively change ownership or permissions and does not repair an existing directory automatically.
- Symlinks, non-directory targets, incorrect ownership/mode and failed service-user write checks stop installation before service activation.
- Provisioning is never applied to an explicit external data path. External paths are operator-managed and must be validated separately; they are not recursively changed.

If an existing `/var/lib/entry` fails validation, inspect its ownership and permissions and correct them deliberately after confirming that it is the intended Entry data directory. Do not use recursive `chown` or `chmod` as an automatic installer repair.

The implementation is tracked by [#754](https://github.com/chrissherlock/entry/issues/754); external-path validation is tracked separately by [#755](https://github.com/chrissherlock/entry/issues/755).

## Safe reading of data-directory settings

### `read-env-file.mjs`

`scripts/read-env-file.mjs` is a Node.js helper for reading the single environment setting that controls persistent application storage:

- `DATA_DIR`: the configured application data directory.

The `readEnvPathSettings`/CLI path-reading interface deliberately reads only `DATA_DIR`. Retired `DB_PATH` assignments are ignored and never influence the selected data directory. The separate `readEnvSettings` interface additionally imports `HOST`, `PORT` and `NODE_ENV` for one-time deployment-config bootstrap; unrelated keys (including secrets) are ignored. Other environment variables, comments, and unrelated lines are ignored.

**It must not be replaced with shell sourcing.** The installer may run with elevated privileges, so evaluating an operator-controlled `.env` file (for example with `source .env`) would allow shell commands and substitutions in that file to execute as the installer user.

### Invocation

The command-line interface takes exactly one positional argument: the path to the environment file.

```bash
node scripts/read-env-file.mjs /opt/entry/.env
```

On success it writes one JSON object to standard output. For example:

```json
{"DATA_DIR":"/var/lib/entry data"}
```

If the file does not exist, the command succeeds and outputs an empty object:

```json
{}
```

If no path is supplied, the command prints usage to standard error and exits with status 2. If the file cannot be read or contains an invalid supported assignment, it prints an error to standard error and exits nonzero. The helper does not create the file or modify its contents.

### Accepted assignment format

The reader is intentionally narrow. It accepts the single-quoted assignment format written by [`update-env-file.mjs`](../scripts/update-env-file.mjs), with optional leading whitespace and optional `export`:

```bash
DATA_DIR='/var/lib/entry data'
# DB_PATH is retired and is not read by Entry.
```

Embedded single quotes use the shell-compatible close/escape/reopen sequence produced by the writer. The parser decodes that representation without invoking a shell. Spaces and shell metacharacters inside the quoted value are returned as literal characters; command substitutions and backticks are never evaluated.

For `DATA_DIR`, the reader rejects:
- unquoted values;
- empty or whitespace-only values;
- unterminated or malformed quoted values;
- duplicate assignments (rather than guessing which value should win);
- carriage returns, line feeds, or NUL characters in a value.

Unrelated lines are ignored, not interpreted. This is not a general-purpose dotenv parser and should not be used as one. If the writer's output format changes, update the reader and its tests together.

### Module API

The module exports three functions for callers and tests:

- `decodeEnvValue(source, key)`: decodes one writer-formatted single-quoted value and includes the key name in validation errors.
- `parseEnvPathSettings(content)`: parses in-memory text and returns an object containing `DATA_DIR` when present.
- `readEnvPathSettings(filePath)`: reads a file and returns the parsed settings; a missing file returns an empty object, while other filesystem errors propagate.

The CLI serializes the result of `readEnvPathSettings` as JSON. Callers should treat returned values as untrusted path input and perform path resolution, absolute-path checks, containment checks, ownership checks, and directory provisioning separately. This reader only performs safe syntactic decoding; it does not establish that a path is valid, safe, writable, or appropriate.

### Tests

Run the focused tests with:

```bash
node --test test/scripts/read-env-file.test.js
```

The tests cover writer-format decoding (including embedded quotes and spaces), both supported keys, ignored unrelated settings, malformed and duplicate assignments, non-execution of command substitutions/backticks, and CLI success/error behavior.

## Resolving the effective system-wide data directory

### `resolve-data-dir.mjs`

The system-wide installer invokes this helper before npm dependency installation or `.env` updates. For an existing installation, it resolves the current `.env` before `git pull`; for a fresh clone, it resolves the cloned configuration immediately after cloning and before npm lifecycle scripts run. An invalid existing configuration therefore cannot be discovered only after the installer has already updated the checkout or installed dependencies. The helper determines the one absolute directory that subsequent provisioning and service-configuration steps must use.

The precedence matches application startup in `src/index.js`:

1. Explicit installer `--data-dir` option.
2. Existing `DATA_DIR` in `.env`.
3. For `--system` installations, `/var/lib/entry`.
4. For non-system-wide/developer installations, the application default, `<install-root>/src/data`, matching `DEFAULT_DATA_DIR` in `src/models/catalog/catalog.js`.

Relative values are resolved against the installation/repository root. This is the same working directory established by `scripts/start-entry.sh` before it launches `src/index.js`. Absolute values remain absolute. Paths containing spaces are passed as quoted arguments and are not subject to shell word splitting or glob expansion.

The helper reads `.env` through `read-env-file.mjs`; it does not source or execute the file. Its CLI option is named `--environment-file` to avoid collision with Node.js' own `--env-file` startup option. Empty values, control characters, malformed supported assignments, and a filesystem-root result are rejected. If an existing system-wide installation has an `.env` file but lacks the resolver helper, the installer stops rather than sourcing the file or updating the installation without a safe preflight. The helper performs syntactic resolution only: ownership, permissions, symlink safety, and provisioning are handled by the relevant installer stages.

### Invocation

```bash
node scripts/resolve-data-dir.mjs \
  --install-dir /opt/entry \
  --environment-file /opt/entry/.env \
  --data-dir '/var/lib/entry data'
```

The `--data-dir` and `--system-wide` arguments are optional. `--system-wide` selects `/var/lib/entry` only when neither `--data-dir` nor `DATA_DIR` is configured. Without `--system-wide`, the existing application default remains `<install-root>/src/data`. On success the helper writes only the resolved absolute path followed by a newline to standard output. Diagnostics go to standard error and failures return a nonzero exit status.

The installer writes the resolved path back as `DATA_DIR` for system-wide installations, so the application receives the same absolute directory selected for provisioning. It passes that exact path to `install-service.sh --system --data-dir`; the service installer independently resolves `.env` when invoked directly without an override. The systemd unit receives the same path in `Environment=DATA_DIR=...` and `ReadWritePaths=...`. Spaces, quotes, backslashes, and systemd percent specifiers are encoded before template substitution. The same rendered placeholder is used for both directives, preventing drift between application configuration and sandbox permissions. An explicit `--data-dir` is also validated before Git or npm can modify the installation. The template renderer's application-executable and data-directory arguments are both optional under `set -u`: the executable defaults to `scripts/start-entry.sh`, and launchd/per-user systemd rendering do not require a system-wide data path. Only the system-wide systemd unit consumes the data-directory argument.

Run the focused tests with:

```bash
node --test test/scripts/resolve-data-dir.test.js test/scripts/systemd-data-dir.test.js
```

The tests cover all precedence levels, the application default, relative and absolute paths, paths with spaces, rejection of unsafe values, and CLI resolution.


## Reading and validating deployment configuration

### read-deployment-config.mjs

This Node.js module is the shared reader/validator for the versioned system-wide deployment configuration. It does not execute shell syntax and adds no runtime dependency.

The configuration contract is defined by:

- [JSON Schema](../deploy/entry-deployment.schema.json)
- [Example configuration](../deploy/entry-deployment.example.json)
- [Architecture, ownership, precedence and lifecycle](deployment-configuration.md)

The module exports:

- `createDefaultDeploymentConfig({ installRoot, serviceUser, serviceGroup, host, port })`: builds and validates version-1 defaults. Service identity must be supplied explicitly; the helper does not guess it.
- `validateDeploymentConfig(value)`: validates the exact version-1 object shape, values and paths, then returns a normalized frozen object.
- `readDeploymentConfig(filePath, { requireRootOwner })`: opens a regular non-symlink file, checks it is not group/other-writable, optionally requires root ownership, parses JSON and validates the result.

CLI:

```bash
node scripts/read-deployment-config.mjs --file /etc/entry/entry.json --require-root-owner
```

On success the CLI writes normalized JSON to standard output. Diagnostics go to standard error and invalid input returns a nonzero exit status. The reader rejects unknown keys rather than silently ignoring misspelled or unsupported deployment settings. Schema upgrades therefore require a deliberate versioned migration.

System-wide callers must request root-owner validation. The config itself and its containing directory must be protected from service-account modification. The reader checks the file's ownership and mode; installer provisioning is responsible for establishing the containing directory's ownership/mode and for passing the root-owner flag.

The helper does not write or mutate config files. Atomic creation/update is handled by [write-deployment-config.mjs](#writedeploymentconfigmjs); installer and service generation both consume this reader.

Focused tests:

```bash
node --test test/scripts/read-deployment-config.test.js
```

Tests cover the checked-in example, default construction, schema shape/version, malformed/unknown/missing values, unsafe paths, file parsing, symlinks, writable permissions, root-owner enforcement and CLI behaviour.


## Creating and updating deployment configuration

### `write-deployment-config.mjs`

This helper is the only installer path that creates or updates the persistent system-wide deployment JSON. It delegates validation to `read-deployment-config.mjs` and writes the complete validated object using a same-directory temporary file, restrictive permissions, fsync and atomic rename.

On first creation it:

- creates/protects the config directory and config file;
- selects the supplied service user/group (it never guesses them);
- imports legacy `DATA_DIR` when present;
- imports only `HOST`, `PORT` and `NODE_ENV` as non-secret runtime settings;
- defaults storage to `/var/lib/entry` only when no legacy storage setting exists;
- provisions the configured runtime environment file, copying the existing legacy `.env` as data when the target does not already exist.

It does not import unrelated `.env` keys or secrets into deployment JSON. The runtime environment file remains the place for secrets and application-specific settings.

On subsequent runs it reads the existing config and preserves all values except explicitly supplied overrides. The installer passes `--data-dir`, `--host` and `--port` only when the operator supplied those options. An existing data-directory change must be handled through the explicit migration workflow; it must not be treated as a harmless config override.

CLI (system-wide; run as root):

```bash
sudo node scripts/write-deployment-config.mjs \
  --file /etc/entry/entry.json \
  --install-root /opt/entry \
  --service-user entry --service-group entry \
  --legacy-env-file /opt/entry/.env
```

The CLI writes the normalized configuration JSON to standard output for safe machine consumption. Diagnostics go to standard error. It exits nonzero on invalid config, unsafe file/directory ownership or permissions, symlinks, invalid legacy settings, or failed atomic writes. It never prints environment values or secrets.

The installer invokes it after clone (for a first install) or after pre-update validation (for an existing installation), and before `npm install`. It rejects attempts to change an existing data directory through an ordinary installer override; such a change requires the explicit verified migration workflow. The configured runtime environment file is then updated atomically with the effective host, port, environment mode, Node binary and data directory, and made readable by the service group without granting write access.

Focused tests:

```bash
node --test test/scripts/write-deployment-config.test.js test/scripts/read-env-file.test.js
```

The installer ordering and configuration-preservation checks are in:

```bash
node --test test/scripts/system-install-tree-permissions.test.js
```

## Migrating deployment configuration schemas

### `migrate-deployment-config.mjs`

This helper is deliberately separate from the normal config reader and writer. It accepts a versioned migration registry, applies only sequential one-version-at-a-time transformations, validates the complete result, and preserves the persistent storage paths (`dataDirectory`, `environmentFile` and `backupDirectory`) across every schema migration. It never reads, copies or edits the runtime environment file; secrets remain outside deployment JSON.

The registry is in `scripts/migrate-deployment-config.mjs`. Version 1 is currently the supported schema and therefore an ordinary v1 invocation is a byte-for-byte no-op. No schema migration steps are registered yet. A future schema release must add and test its explicit migration step before changing the supported current version. Unknown historical versions, missing migration steps and future versions fail closed.

Dry-run (the default is non-mutating; shown explicitly):

```bash
sudo node scripts/migrate-deployment-config.mjs --file /etc/entry/entry.json --dry-run
```

Apply a registered migration:

```bash
sudo node scripts/migrate-deployment-config.mjs --file /etc/entry/entry.json --apply
```

For a system-wide apply, the helper requires root, a root-owned protected config and a protected containing directory. It writes an exclusive `entry.json.vN.bak` backup, verifies the backup's SHA-256 digest, validates the complete migrated object, then uses a same-directory temporary file, fsync and atomic rename. A pre-existing backup is never overwritten. If the replacement fails after commit, the helper attempts an atomic restore from the original bytes; if automatic rollback also fails, the diagnostic identifies the backup to restore manually. Keep backups under the same administrative protection as the live config. The CLI's `--allow-unprivileged` switch exists for isolated developer/test fixtures only; it disables the root-owner requirement and must not be used for a production system-wide configuration.

The installer supports the explicit opt-in:

```bash
sudo ./scripts/install-entry.sh --system --migrate-config
```

This runs the migration helper before Git/npm update operations. It does not silently migrate configuration during an ordinary install/update. The option is valid only with `--system` and requires an existing `/etc/entry/entry.json`. The same helper API (`migrateDeploymentConfig` and `planDeploymentConfigMigration`) is available to the future data-migration workflow in #761; config-schema migration remains separate from moving application data.

Focused tests:

```bash
node --test test/scripts/migrate-deployment-config.test.js
```

## System-wide installation lifecycle

A system-wide installation is Linux-only and is invoked with root privileges through sudo:

```bash
sudo ./scripts/install-entry.sh --system
```

A first install defaults to the non-root account that invoked sudo. Unless `--dir` is supplied, the release checkout is placed at `/opt/entry`. When `/etc/entry/entry.json` already exists, the installer loads its validated install root and service identity; an existing configured service identity is not replaced with the invoking user's identity.

The installer distinguishes a newly cloned tree from an existing checkout:

1. **New clone:** the installer uses a restrictive umask while cloning, installs dependencies, then calls `secure-system-install-tree.sh` for that newly created tree only.
2. **Existing checkout:** before Git or npm can modify it, the installer checks that the tree is root-owned, has no group/other-writable entries, contains no symlinks, and contains no unsupported special filesystem entries. It refuses an unsafe tree rather than trying to repair it.
3. **Configuration:** `/etc/entry/entry.json` is root-owned and not service-writable. The runtime environment file named by `storage.environmentFile` is kept separately, assigned to root and the service group with mode `0640`, allowing the service to read configuration without making it writable.
4. **Service scripts:** shell scripts are made executable by the owner and service group. Other-user permissions are not broadened.
5. **Service registration:** the installer invokes `install-service.sh --system --data-dir "$DATA_DIR"`. The service generator reads and validates the same `/etc/entry/entry.json`; it does not resolve a separate data-directory default. An explicit `--data-dir` is retained for compatibility but must resolve to the configured `storage.dataDirectory`; changing storage requires the verified migration workflow. The generator derives service user/group, data directory, runtime environment file, host, port and Node environment from the config, then renders the configured data path identically into launcher environment and `ReadWritePaths`. It validates the configured runtime environment file is a regular non-symlink file and readable by the configured service account before daemon reload or activation. `install-service.sh --system --dry-run` prints the fully rendered unit without installing it.

### `install-service.sh` — system-wide service generation

For `--system --install`, the script requires Node.js and `scripts/read-deployment-config.mjs`, reads `/etc/entry/entry.json` (or the explicitly selected `ENTRY_DEPLOYMENT_CONFIG` path), and requires root ownership for actual activation. Invalid, missing, unsupported or unsafe config fails before a unit is rendered or `systemctl daemon-reload` is called. The configured `installation.root` must match the checkout from which the script is running.

The generated systemd unit uses `service.user` and `service.group`, and passes these validated deployment values to `start-entry.sh`:

- `storage.environmentFile` as `ENTRY_ENV_FILE`;
- `storage.dataDirectory` as the authoritative `ENTRY_CONFIG_DATA_DIR` and the sole `ReadWritePaths` entry;
- `runtime.host`, `runtime.port` and `runtime.nodeEnvironment` as `ENTRY_CONFIG_*` values.

The launcher marks the deployment-owned unit values read-only before sourcing the runtime environment file for secrets and application-specific settings, then re-applies the deployment-owned values so a stale `DATA_DIR`, `HOST`, `PORT` or `NODE_ENV` in the environment file cannot override the deployment config. The release-local `.entry-runtime-mode` file is ignored by system-wide services. Developer/user services continue to use the repository `.env` and runtime-mode behaviour.

The legacy `--data-dir` argument is accepted only when its normalized path matches the persisted config. It does not rewrite deployment config or bypass the explicit migration process. Before installing/restarting the unit, the script checks that the environment file is a root-owned regular non-symlink file, owned by the configured service group, group-readable, not writable by group/others, and has no other-user permissions. Every parent directory must be root-owned, real and not group/other-writable. It also checks that the configured service user, running with the configured systemd primary group, can traverse the path and read the file. Unit paths and values are escaped for systemd syntax, including spaces, quotes, backslashes and percent specifiers. Data and runtime-environment paths support those characters. The installation root itself rejects backslashes because Node.js ESM cannot load a script from a file URL containing an encoded backslash; spaces, quotes and percent characters remain supported.

### `start-entry.sh` — runtime launcher

The launcher uses `ENTRY_ENV_FILE` when supplied; otherwise it retains the developer default `<repository>/.env`. In system-wide mode (`ENTRY_SYSTEM_WIDE=1`) the configured environment file must exist and must not be a symlink. After loading it, the launcher exports the deployment-owned data directory, host, port and Node environment passed by the generated systemd unit. It does not allow `.entry-runtime-mode` to override those values. The data directory is prepared from `DATA_DIR` when present; otherwise the launcher prepares the same `<repository>/src/data` default used by the application. The launcher does not interpret `DB_PATH` or create a separate attachments directory from `ATTACHMENTS_DIR`.

Focused tests for service generation, path escaping, runtime precedence and shell syntax:

```bash
node --test test/scripts/systemd-data-dir.test.js
```

## Release-tree permission contract

For a newly cloned system-wide installation:

- Owner: `root`.
- Group: the primary group of the sudo-invoking service account.
- Directories: owner read/write/traverse; service group read/traverse; no permissions for other users; setgid enabled so new entries inherit the service group.
- Regular files: owner read/write; service group read; no permissions for other users. Existing executable bits are retained, and the installer ensures shell scripts are executable by owner and group.
- The service account can read and execute the application but cannot modify release files or directories.

The recursive `chown` and `chmod` in `secure-system-install-tree.sh` are intentionally scoped to the fresh clone created by the current installer invocation. They are not a general-purpose repair operation.

### Why existing trees are refused

An existing checkout may contain operator-managed files, credentials, symlinks, or local modifications. Recursively changing its ownership or modes could destroy intentional permissions or expose sensitive data. The installer therefore validates and refuses an unsafe existing tree; it does not silently run recursive `chown` or `chmod` over it.

If preflight fails, inspect the reported path and decide whether to migrate the checkout or create a separate clean system-wide installation. Do not bypass the check with an indiscriminate recursive permission command.

### Existing system-wide data at the legacy default

Older system-wide installations may have persistent data under `<install-root>/src/data`. When no explicit `DATA_DIR` is configured, the installer checks that location before pulling code or installing dependencies. If it finds any file, symlink, or special filesystem entry, it refuses the upgrade rather than redirecting the service to an empty `/var/lib/entry` and making the old data appear to disappear. Supply an intentional external `--data-dir` only when that is the operator's actual data location; do not use it to bypass the legacy-data warning. The explicit, verified migration workflow is tracked in [issue #761](https://github.com/chrissherlock/entry/issues/761) and must be completed before treating legacy data as migrated. Back up the complete old data directory before any migration. The original data must remain intact until the new installation has been independently verified.

## Operational guidance

- Run the installer as the intended administrator using sudo; do not invoke the system-wide helper manually.
- Keep application/release files separate from persistent application data. The release tree is intended to be non-writable by the service account; persistent data requires a separately managed writable location.
- Review changes to these scripts together with this document and the systemd unit template. A permission change can alter the security boundary even when application code is unchanged.
- After changing deployment behavior, test both a fresh installation and an update of a prepared existing installation. Confirm the service can read its release and configuration while being unable to write to the release tree.

## Related documentation

- [Installation and deployment guide](../INSTALL.md)
- [Supported platforms and component compatibility](../supported-platforms.md)
- [Systemd service template](../deploy/systemd/entry-system.service)


## Non-destructive legacy data copy engine

### `copy-legacy-data.mjs`

This helper is the filesystem-copy component of the explicit legacy data migration. It is intentionally separate from service orchestration and deployment-config updates.

The helper accepts only the exact legacy source path `<installation.root>/src/data`. It scans the tree without following symlinks and refuses special filesystem entries, source/destination overlap, unsafe destination-parent paths, empty sources and an existing destination. The dry-run output contains a deterministic relative-path manifest, file sizes and SHA-256 digests. SQLite databases, WAL/SHM sidecars, attachments and setup-token files are copied as opaque regular files; the helper does not open or rewrite SQLite databases.

Apply mode requires explicit numeric service UID/GID values and root privileges. Directories are created as `0750`, regular files as `0640`, and ownership is set to the configured service identity. Files are copied through no-follow file descriptors, hashed while copying, fsynced, and independently re-inspected at the destination. The source is re-inspected after copying and must still match the initial manifest. A failed/interrupted copy leaves the source unchanged and deliberately retains any incomplete destination for operator inspection; it is never automatically deleted.

**Dry-run/report:**

```bash
node scripts/copy-legacy-data.mjs \
  --install-root /opt/entry \
  --destination /var/lib/entry \
  --uid 991 --gid 991
```

**Explicit copy:**

```bash
sudo node scripts/copy-legacy-data.mjs \
  --install-root /opt/entry \
  --destination /var/lib/entry \
  --uid 991 --gid 991 --apply
```

Replace the UID/GID with the numeric identity configured in `/etc/entry/entry.json`; do not assume the example values. The script prints a JSON manifest/report to stdout and diagnostics to stderr. It does not stop or start `entry.service`, update deployment config, rewrite the runtime environment file, or install the systemd unit. Those operations belong to the higher-level migration workflow.

Focused tests:

```bash
node --test test/scripts/copy-legacy-data.test.js
```


## Transactional deployment/runtime storage switch

### `switch-deployment-storage.mjs`

This internal helper is used by the explicit legacy-data migration orchestrator after the copy engine has verified the destination. It is not a general-purpose way to change an installation's storage location.

The helper reads and validates the root-protected deployment JSON and the configured runtime environment file. Both must be regular non-symlink files in protected parent directories. The destination must already exist as a real directory outside the installation tree; creating and ownership-provisioning it is the responsibility of the preceding copy step.

Before changing either file, the helper creates exclusive mode-0600 backups and verifies their SHA-256 digests. It stages both replacement files beside their originals, fsyncs the staged files, and commits them with atomic renames. The deployment JSON's storage.dataDirectory and runtime DATA_DIR are set to the same absolute path. Retired DB_PATH assignments are removed from the runtime environment file. All unrelated runtime environment lines, comments and secrets are preserved.

If a replacement or directory fsync fails, already-committed files are restored from the captured original bytes and metadata. If rollback itself fails, the error reports both retained backup paths for manual recovery. Backups are deliberately retained after success. The helper never deletes or modifies the legacy source data.

This module has no standalone CLI; it is imported by the operator-facing migration command. Its exported API is:

- switchDeploymentStorage({ configFile, destinationDirectory, expectedCurrentConfigSha256, expectedCurrentEnvironmentSha256, requireRootOwner }): validate and switch both configuration files, refusing stale preflight digests when supplied. Its result includes retained backup paths and SHA-256 digests for both old and new files.
- restoreDeploymentStorage({ configFile, configBackup, environmentBackup, expectedCurrentDataDirectory, expectedCurrentConfigSha256, expectedCurrentEnvironmentSha256, expectedConfigBackupSha256, expectedEnvironmentBackupSha256, requireRootOwner }): restore both original files after a later migration stage fails. It rejects stale state, concurrent operator changes and backup digest mismatches.
- Optional renameFn and syncDirectoryFn dependencies allow deterministic failure injection in tests.

The operation requires root when requireRootOwner is true (the default). The destination must have been created and verified by the copy engine before this helper is called. The helper does not stop or start systemd or install a unit.

Focused tests:

```bash
node --test test/scripts/switch-deployment-storage.test.js
```


## Systemd migration lifecycle

`scripts/systemd-migration.mjs` is the systemd lifecycle adapter used by the explicit legacy data migration workflow. It does not define a second unit template: its default renderer invokes `scripts/install-service.sh --system --dry-run` against the already-committed deployment configuration.

### Safety and ordering

1. Call `stopAndVerifyInactive()` before copying persistent data. It runs `systemctl stop entry.service` and requires `systemctl show --property=ActiveState --value entry.service` to return exactly `inactive` and `systemctl show --property=MainPID --value entry.service` to return `0`. A stop error, active state or remaining main process is a hard failure.
2. After the destination has been copied and verified and the deployment/runtime configuration has been switched, call `installGeneratedUnit({ config })`. It renders from the shared installer, validates `User`, `Group`, `ENTRY_ENV_FILE`, `ENTRY_CONFIG_DATA_DIR`, `DATA_DIR` and `ReadWritePaths` against the validated config, captures the previous unit and metadata, stores a protected digest-checked backup, atomically replaces the unit and runs `systemctl daemon-reload`. It never enables or starts the service.
3. Call `activateAndWaitReady({ config })` only after the orchestrator has committed the new configuration and unit. It starts the service and probes the application's `/readyz` endpoint until ready or the bounded timeout expires. A readiness failure triggers a best-effort stop and is returned to the orchestrator for rollback.
4. On rollback, restore the deployment/runtime config first, then call `restorePreviousUnit({ snapshot, configRestored: true, restartPreviousService: true, previousConfig })` only when the orchestrator has verified the old config is back. The helper restores the old unit and reloads systemd; it does not restart the old service unless explicitly requested with the config-restored confirmation.

### Module API and testing

- `createSystemdMigrationController(options)` creates a controller with injectable command runner, renderer, unit writer/restorer, readiness probe, clock, and sleep function.
- `inspectCurrentUnit()` captures the protected unit bytes and metadata before the migration begins; `restoreInspectedUnit(snapshot, { expectedCurrentSha256 })` restores it only when the current file is unchanged or matches a known migration-generated digest, then reloads systemd.
- `stopAndVerifyInactive()` stops the unit and verifies the inactive state.
- `installGeneratedUnit({ config, expectedPrevious })` installs and reloads without activation; it refuses if the unit changed since preflight, and passing `activate: true` is rejected.
- `activateAndWaitReady({ config })` is the only normal activation method.
- `restorePreviousUnit({ snapshot, ... })` restores the captured unit only if its bytes and metadata still match the installed snapshot; it refuses to overwrite a later operator edit. A rollback restart requires both `restartPreviousService: true` and `configRestored: true`.
- Focused tests: `node --test test/scripts/systemd-migration.test.js test/scripts/systemd-data-dir.test.js`.

The default command runner uses argument arrays (never shell interpolation). Unit files and backups must be regular, non-symlink files in a protected real directory. Backups are retained for operator inspection/recovery and are not automatically deleted.


## Explicit legacy data migration workflow

### `migrate-legacy-data.mjs`

This is the operator-facing coordinator for the previously separate copy, config-switch and systemd lifecycle components. It is the implementation of [issue #768](https://github.com/chrissherlock/entry/issues/768). It is intentionally separate from the ordinary installer/update path: normal installation never silently relocates persistent data.

The command uses the shared deployment-config reader and `planDeploymentConfigMigration` schema API as a read-only preflight; if a schema upgrade is required, it refuses and directs the operator to run that explicit upgrade first. It also requires a valid system-wide v1 deployment config, root privileges, a non-root configured service identity, a protected runtime environment file, and the exact legacy source `<installation.root>/src/data`. The configured `storage.dataDirectory` must point to that exact path. If the deployment config points to an explicit external directory, the command refuses; it never guesses that an external directory should be moved. The destination defaults to `/var/lib/entry` and may be changed with `--destination`; it must be a new, non-existing directory outside the installation tree with a safe existing parent.

**Dry-run is the default and does not stop the service or modify files:**

```bash
sudo node scripts/migrate-legacy-data.mjs
```

The JSON report includes the exact source/destination, configured service identity, deterministic file manifest, file and directory counts, and total bytes. Review the manifest and ensure a separate backup of the complete source exists before applying.

**Apply requires both the explicit apply option and exact confirmation phrase:**

```bash
sudo node scripts/migrate-legacy-data.mjs --apply --confirm MOVE-ENTRY-DATA
```

An alternate destination and config file can be supplied explicitly:

```bash
sudo node scripts/migrate-legacy-data.mjs \
  --destination /srv/entry-data \
  --apply --confirm MOVE-ENTRY-DATA
```

### Apply sequence

1. Revalidate the deployment JSON and runtime environment; require runtime `DATA_DIR` to agree with the authoritative config. Resolve numeric service UID/GID and validate the protected systemd unit path before stopping anything.
2. Stop `entry.service` and require its systemd `ActiveState` to be exactly `inactive`. If stopping or verification fails, do not copy.
3. Copy the exact legacy tree using `copy-legacy-data.mjs`'s verified copy engine. It copies regular files as opaque bytes (including SQLite DB/WAL/SHM and attachments), applies service ownership/modes, verifies destination SHA-256 manifests, and confirms the source manifest did not change.
4. Recheck config/runtime digests so operator changes made during the copy are not overwritten. Atomically switch deployment JSON and runtime environment paths together, retaining digest-verified backups.
5. Read the committed config and environment again, then render the systemd unit through the shared `install-service.sh --system --dry-run` path. Verify service identity, environment file, `DATA_DIR`, `ENTRY_CONFIG_DATA_DIR` and `ReadWritePaths` all agree. Capture and compare the original unit snapshot before atomic replacement and `systemctl daemon-reload`.
6. Explicitly start the service and poll its HTTP `/readyz` endpoint for a bounded interval. A start/readiness failure triggers rollback; the old service is restarted only after the original config and unit have been restored, and only if its readiness check succeeds.

### Failure and retention policy

The source tree is never deleted, renamed or modified. The migration never automatically deletes a partially or fully copied destination; it is retained for operator inspection. Deployment JSON and runtime environment backups, plus the previous systemd unit backup, are retained after success. Keep these backups protected and include them in the operator's normal backup/retention process.

On failure, the workflow first re-verifies that the service is inactive before changing config or unit state. If inactivity cannot be verified, it makes no further config or unit changes, leaves the current migration state in place, reports that the service may still be active, and includes retained backup paths. Once inactivity is confirmed, it attempts to restore both config files and the previous unit before attempting to restart the old service. If config/runtime rollback, unit restoration or old-service readiness cannot be verified, the service is left stopped and the error reports the recovery state. If a config, runtime environment or unit changes concurrently after preflight, the migration refuses to overwrite the newer operator-managed state. A failed copy can leave an incomplete destination; inspect it before a manual retry because the copy engine intentionally refuses to overwrite an existing destination.

Expected downtime covers the stop, copy, config/unit switch and readiness probe. It depends on the size of the data tree and storage performance; the dry-run total-byte count provides a basis for estimating the copy window. Take an independent backup and schedule an appropriate maintenance window before applying.

### Focused tests

```bash
node --test \
  test/scripts/migrate-legacy-data.test.js \
  test/scripts/copy-legacy-data.test.js \
  test/scripts/switch-deployment-storage.test.js \
  test/scripts/systemd-migration.test.js \
  test/scripts/systemd-data-dir.test.js
```

## System-wide installation path preflight

Before creating or updating a system-wide checkout, `install-entry.sh` runs `validate-system-install-path.mjs` using the service identity recorded in deployment configuration (or the invoking non-root sudo identity for a first installation).

The helper checks the existing parent chain and, when present, the installation directory itself. Every checked component must be a real directory, root-owned, and not group/other-writable; the configured service user must be able to traverse it. Symbolic links and non-directory components are rejected. The immediate parent of a not-yet-created installation directory must already exist.

The helper does not create directories or change ownership or permissions. If a parent is inaccessible or unsafe, correct the path deliberately or choose a different installation root. This check runs before `mkdir`, clone, Git update and npm installation. The service installer retains its separate final access preflight before unit activation.


## Final systemd service-user access preflight

### `verify-system-service-access.mjs`

The final service-install gate runs as the exact `service.user` and `service.group` persisted in `/etc/entry/entry.json`, not the sudo caller's inferred identity. It verifies that the service identity can traverse every parent directory leading to the installation and runtime paths; read and execute `scripts/start-entry.sh`; read `package.json`; traverse the installed dependency directory; read the configured runtime environment file; and read, write and traverse the persistent data directory. It then creates and removes a uniquely named temporary probe file in the data directory to verify effective write access.

The helper is called after existing data-directory and environment-file policy checks, but before changing launcher mode, writing the systemd unit, `systemctl daemon-reload`, or `systemctl enable --now`. A failed check exits non-zero with a path-oriented remediation message. It does not print environment contents or attempt ownership/mode repairs.

`--dry-run` is non-mutating: it reports the configured service identity and all resolved paths, and does not create a probe file or claim access was verified. The rendered unit separately shows the corresponding `User=`, `Group=`, `WorkingDirectory=`, `ExecStart=`, environment and writable-state settings.

Focused tests:

```bash
node --test test/scripts/system-service-access.test.js test/scripts/systemd-data-dir.test.js
```


## Standalone Leasing service database

The independently runnable Leasing HTTP service (`node apps/leasing/server.js`) owns a separate SQLite database. It is not the same file as the Catalog-mounted Leasing module database, and it does not automatically share or merge data with that database.

The standalone entrypoint resolves its database in this order:

1. An explicit non-empty `LEASING_DB_PATH` always wins. This preserves operator-managed external database locations exactly as configured.
2. In production (`NODE_ENV=production` or `prod`) and system-wide mode (`ENTRY_SYSTEM_WIDE=1`), the default is `<DATA_DIR>/leasing/standalone.sqlite`; if `DATA_DIR` is not supplied, the default root is `/var/lib/entry`.
3. In developer/non-production checkouts, the historical default remains `<checkout>/data/leasing.sqlite`.

The production path is outside immutable release directories. SQLite WAL/SHM and journal sidecars are created alongside the database by SQLite. The service identity therefore needs write and traverse access to the selected database directory; for a system-wide deployment using the shared `DATA_DIR`, that directory must be included in the service manager's writable-state policy.

### Existing production installations

The default change is deliberately not an automatic migration. If the old release-relative `data/leasing.sqlite` exists and the new stable database does not, startup stops with an actionable error rather than creating an empty database and making existing lease records appear to have disappeared. If both paths exist, startup also stops because the authoritative database is ambiguous.

Resolve this explicitly by either setting `LEASING_DB_PATH` to the verified existing database path, or performing a separately backed-up, stopped-service migration to the stable path and verifying the result before retiring the old file. The application never copies, moves, deletes, merges or rewrites the existing database automatically.

The path resolver is `apps/leasing/database-path.js`. It has no filesystem side effects; `apps/leasing/db.js` creates the selected parent directory when the database is opened. Focused tests:

```bash
node --test test/unit/modules/leasing/standalone-database-path.test.js
```


## Linux system-wide data-path trust preflight

System-wide Linux installation and direct systemd service installation validate the full existing path to the managed `/var/lib/entry` directory or configured external `DATA_DIR` before activating the service. The check is read-only for external paths and fails closed if ownership, write permissions, account membership or ACL information cannot be established.

For system-wide installs, `install-entry.sh` first creates a temporary staging checkout of the release it is about to install. The release's own `preflight-system-data-dir.mjs` and `validate-system-install-path.mjs` run from that staging checkout before the installer changes the real installation checkout, writes `/etc/entry/entry.json`, changes `/etc/entry` metadata, installs optional OCR packages or npm dependencies, or activates the service. The staging checkout is removed when the installer exits. On an update, the installer fetches and fast-forward merges the exact staged commit that passed preflight; it does not re-resolve a moving branch after validation. On a fresh install, the staged checkout itself is cloned into the installation directory and its origin URL is restored. This also makes the system-wide preflight available to the documented `curl | bash` entry point without relying on helper files in the caller's working directory.

The preflight resolves the effective DATA_DIR from the existing deployment config, explicit `--data-dir`, or legacy `.env` settings using the release's own resolver. It does not create the managed directory, write config, repair ownership or permissions, or modify an operator-managed external path. Existing-path validators perform a uniquely named temporary create/delete probe as the service identity to confirm effective access; no persistent file or metadata change is intended. For a missing managed `/var/lib/entry`, preflight verifies the protected parent chain without creating the directory; the later provisioning step creates it only after preflight succeeds. Existing managed directories are checked using the same provisioning contract. External paths must already exist and pass the complete Linux ownership, permissions and ACL policy.

The Linux preflight requires the distribution's `getfacl` utility (normally supplied by the `acl` package), plus `getent` and `id`. Install the ACL tools before running a system-wide install. Missing tools or incomplete command output cause validation to fail; the installer does not silently fall back to mode-bit-only checks.

The policy trusts root and the configured service/operator UID. Every path component must be owned by one of those trusted UIDs; an untrusted owner can change directory permissions and is rejected even if its current mode is not writable. Group-writable path components are accepted only when `/etc/nsswitch.conf` proves that both `passwd` and `group` use the `files` source exclusively, so full local account enumeration is available, and enumeration shows no other non-root UID in that group (including primary-GID and supplementary membership). Hosts using LDAP, SSSD, winbind, systemd user databases, `compat`, or any other additional NSS source fail closed for group-writable components because successful `getent` enumeration cannot prove completeness. Named ACL write grants to other UIDs/groups are rejected. Only the explicit system temporary-directory ancestors `/tmp`, `/var/tmp` and `/dev/shm` receive the narrow root-owned sticky-bit exception; arbitrary sticky directories and these directories as the configured data-directory target are rejected.

External data directories are never created, chowned, chmodded or have their ACLs changed by Entry. Create and secure an external directory as an operator, then rerun installation. The managed `/var/lib/entry` directory is provisioned by Entry and subsequently checked against the same trust policy.

This is a Linux system-wide policy only. macOS user-mode launchd runs as the installing user's UID and uses the separate macOS policy below, not this service-group validator. The Linux policy protects against different, untrusted UIDs under the inspected directory/ACL model. It does not protect against root, the trusted operator/service UID, or a compromised process running as that UID. The resolver and later Catalog operations remain path-based and do not provide atomic object-identity binding; this residual same-UID/privileged-actor limitation is explicitly outside the supported threat model. The cross-UID descendant audit and destructive-operation preflight are implemented under [#780](https://github.com/chrissherlock/entry/issues/780); [#673](https://github.com/chrissherlock/entry/issues/673) was closed as not planned after that boundary was verified.

## macOS user-mode DATA_DIR trust preflight

### `verify-macos-data-path-trust.mjs`

The macOS LaunchAgent runs as the installing user's UID. Before runtime configuration changes, npm lifecycle scripts, LaunchAgent file creation or launchd activation, the installer resolves the effective DATA_DIR and runs this read-only verifier. Direct `install-service.sh` calls repeat the check immediately before any LaunchAgent mutation. An explicit `--data-dir <path>` is accepted for macOS user-mode service installation and is resolved relative to the repository root, matching the application resolver.

**CLI:**

```bash
node scripts/verify-macos-data-path-trust.mjs --data-dir "$HOME/entry/src/data"
```

The target is normally required to exist as a canonical absolute directory. The sole missing-target exception is the application's exact default leaf, `<repository>/src/data`, on a fresh install. The installer passes `--allow-missing-target` only for that exact path; the verifier then inspects every existing ancestor and requires the immediate parent to be canonical, privately user-owned, non-sticky, and readable/writable/traversable by the current UID. It does not create the missing leaf. The application creates it later when opening the Catalog. Arbitrary missing external paths and missing intermediate ancestors are rejected. For an existing target, the verifier walks every component from filesystem root to DATA_DIR using `lstat`. In both cases it rejects symlinks and non-directories and requires each inspected component to be owned by root or the current user. Group/other write permissions are rejected except for the explicitly allowlisted root-owned sticky temporary ancestors `/private/tmp` and `/private/var/tmp`. The target itself never receives the sticky-directory exception. The target must be readable, writable and traversable by the current user; ancestors must be traversable.

The verifier inspects macOS ACLs using `ls -lde`. Unrecognised or incomplete ACL output fails closed. Allow ACEs granting directory-mutation permissions to untrusted principals are rejected; deny ACEs are not treated as grants. Group ACEs for `admin` and `wheel`, and group-writable components belonging to those groups, are treated as privileged administrative access. This is an explicit threat-model boundary: members of those groups are privileged actors and are not protected against by this policy. Other group grants are treated as potentially shared with untrusted local accounts and rejected. The observed home-directory ACE `group:everyone deny delete` is a deny-only entry and is accepted.

**Threat boundary and limitations:** the policy is for the macOS user-mode installing/service UID. It protects against different, untrusted local UIDs under the inspected POSIX mode and ACL model. It trusts root, the current installing/service UID, and privileged `admin`/`wheel` actors. It does not protect against a compromised process running as the same UID, root or privileged administrators. Catalog path-based operations still retain residual check/use race exposure against those excluded actors; no atomic object-identity or general TOCTOU guarantee is claimed. The cross-UID descendant audit and destructive-operation preflight are implemented under [#780](https://github.com/chrissherlock/entry/issues/780); [#673](https://github.com/chrissherlock/entry/issues/673) is closed as not planned under this threat model. The verifier does not repair paths: no directory is created, and ownership, mode bits, ACLs and contents are never changed. A missing target, symlink, unsafe ancestor, untrusted ACL grant or uninspectable ACL stops installation; the operator must correct the path deliberately.

**Operations and permissions:** read-only metadata/access inspection. Requires macOS, Node.js and permission to inspect the full path. The CLI prints the verified canonical path and UID on success and exits non-zero on failure. It does not require Homebrew or Linux ACL tools.

**Focused tests:**

```bash
node --test \
  test/scripts/verify-macos-data-path-trust.test.js \
  test/scripts/macos-data-path-installer-integration.test.js
```

Native MacBook Air coverage was manually run on macOS 27.2.1 (build 26B131), Apple Silicon arm64 (Mac15,12), Node.js v26.15.0, APFS with ownership enabled. The test DATA_DIR was the maintainer's existing `/Users/christophersherlock/repos/entry/src/data` (UID 501, GID 20, mode 0755); the home directory is mode 0750 and has the deny-only ACL `group:everyone deny delete`, which the verifier correctly accepts. On branch head `a2dfa7906165bc062b6ded210c8b7b75999ea853`, the combined verifier and installer integration suite passed **23/23 tests** (21 verifier cases and 2 installer-ordering checks). Both `bash -n scripts/install-entry.sh` and `bash -n scripts/install-service.sh` passed. The native verifier accepted the real DATA_DIR without persistent filesystem changes, and `bash scripts/install-service.sh --data-dir "$HOME/repos/entry/src/data" --dry-run` repeated the check and rendered the LaunchAgent plist without installing or activating it. The CI workflow currently runs on Ubuntu only; this native run is manual coverage, not a macOS CI guarantee. The implementation and native validation are tracked by [#778](https://github.com/chrissherlock/entry/issues/778).


## Catalog runtime creation permissions

The canonical `start-entry.sh` launcher sets `umask 077` before it creates the default DATA_DIR and before it execs Node. The server entrypoint also calls `process.umask(0o077)` before opening or migrating the Catalog, so direct `node src/index.js` launches receive the same restrictive file-creation policy. This is independent of the invoking shell, systemd or launchd defaults.

New Catalog directories created with Node's normal `mkdir` defaults are therefore owner-only (normally mode `0700` on POSIX), and newly created regular files/SQLite databases are owner-only (normally `0600`). The launcher does not chmod or chown existing DATA_DIR contents; the system-wide managed root retains its separately provisioned `root:<service-group>` mode `2770` contract.

**Important limitation:** this runtime umask is the creation-side control; it does not itself inspect or repair existing directories below DATA_DIR. The completed descendant trust audit in [#780](https://github.com/chrissherlock/entry/issues/780) supplies that separate inspection and fail-closed policy, including existing nested directories and regular files. Together with the Linux/macOS ancestor policies, this establishes the supported different-UID boundary for inspected Catalog storage. It does not protect against the trusted Entry process UID, root or privileged administrators, and it does not make path-based operations intrinsically race-free.

Focused regression test:

```bash
node --test test/scripts/catalog-runtime-umask.test.js
```

### `preflight-system-data-dir.mjs`

This is the release-matched, Linux system-wide installer preflight. The installer runs it from a temporary staging checkout before mutating the real installation.

**CLI:**

```bash
node scripts/preflight-system-data-dir.mjs \
  --config-file /etc/entry/entry.json \
  --install-root /opt/entry \
  --legacy-env-file /opt/entry/.env \
  --service-user <operator-user> \
  --service-group <operator-group> \
  [--data-dir <absolute-or-relative-path>]
```

The helper reads and validates the existing deployment config when present. Otherwise it resolves DATA_DIR using the explicit override or the legacy environment file, falling back to the managed `/var/lib/entry` default. An explicit override cannot silently change a persisted deployment config. External paths use `validateExternalDataDirectory`; the managed path uses the existing provisioning checks, but a missing managed directory is not created during preflight.

**Operations and permissions:** non-destructive preflight. It inspects configuration, directory metadata, ownership, ACLs and service identity/access. It does not create the managed DATA_DIR, chown, chmod, change ACLs, migrate data or write deployment configuration. Existing-path validators create and remove a uniquely named temporary access-probe file as the service identity; no persistent file or metadata change is intended. It must run as root for system-wide validation. The later provisioning/configuration steps repeat their own checks before mutation.

**Focused tests:**

```bash
node --test test/scripts/preflight-system-data-dir.test.js
```

### `verify-linux-data-path-trust.mjs`

This is an internal, Linux-only helper imported by `validate-external-data-dir.mjs` and `provision-system-data-dir.mjs`; it is not a standalone CLI command.

**API:** `verifyLinuxDataPathTrust({ target, serviceUser, serviceGroup, fsApi?, runner?, platform? })`

- `target`: existing canonical absolute directory whose path components must be inspected.
- `serviceUser` / `serviceGroup`: configured non-root systemd identity. The user UID is the trusted operator/service UID; this helper does not create or migrate service accounts.
- Optional `fsApi`, `runner` and `platform` parameters exist for deterministic tests and platform-gating; production callers use Node's filesystem and child-process APIs.

**Success output:** a frozen object containing the canonical target, resolved numeric service UID/GID and number of inspected path components. **Failure:** throws an actionable error; callers abort installation before service activation.

**Operations and permissions:** read-only filesystem inspection. It walks from filesystem root to target with `lstat`, resolves numeric UID/GID and account memberships using `id` and `getent`, and inspects each component's access/default ACL using `getfacl -c -p -n -E`. It does not create directories, probe-write files, or change ownership, mode bits or ACLs. It must run in the privileged installer context where it can inspect all path components and account memberships. The separate service-user access probe remains responsible for proving effective write access.

**Trust checks:** only root and the configured service/operator UID may own path components. Group write is permitted only when account enumeration proves no other non-root UID shares that GID. Named user/group ACL write grants and unsafe default ACL grants are rejected. Empty, incomplete, malformed, duplicate or non-numeric ACL entries fail closed. Only `/tmp`, `/var/tmp` and `/dev/shm` are allowlisted for the root-owned sticky shared-ancestor exception; arbitrary sticky directories and any of those paths as the configured target are rejected.

**Focused tests:**

```bash
node --test \
  test/scripts/preflight-system-data-dir.test.js \
  test/scripts/verify-linux-data-path-trust.test.js \
  test/scripts/validate-external-data-dir.test.js \
  test/scripts/provision-system-data-dir.test.js
```

The helper's threat boundary excludes root, the trusted operator/service UID and compromised processes running as that UID. It does not solve same-UID path replacement races; those are explicitly outside the supported threat model. The cross-UID descendant audit and destructive-operation preflight are implemented under [#780](https://github.com/chrissherlock/entry/issues/780), and [#673](https://github.com/chrissherlock/entry/issues/673) is closed as not planned. Reassess this boundary if deployment isolation or the supported attacker model changes.
