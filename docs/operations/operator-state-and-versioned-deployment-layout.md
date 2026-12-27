# Operator State Manifest and Versioned Deployment Layout

This specification defines the source-grounded operator-state manifest, canonical versioned release layout, configuration precedence, permissions, and safe conversion rules for Entry.ERP (`#694`, supporting `#692` and `#693`).

## 1. Source-Grounded Operator State Manifest (`AC-01.1`)

| Category | Current Path / Source | Writer | Mutability | Retention & Upgrade Rule |
|---|---|---|---|---|
| **System deployment config** | `/etc/entry/entry.json` (`scripts/install-entry.sh`) | Installer (`--system`) | Operator-managed | Shared outside releases. Never deleted on upgrade. |
| **Runtime environment** | `<install>/.env` (`scripts/update-env-file.mjs`) | Installer / operator | Operator-managed (`0640`) | Preserved in `<root>/shared/.env`. Never overwritten blindly. |
| **Persistent Catalog & tenant data** | `DATA_DIR` (`catalog.db`, `identity.db`, `core.db`, `erps/`, `systems/`, `apps/`, `backups/`) | `src/models/catalog/catalog.js` | Mutable persistent data (`0700`/`0600`) | Always outside release directories. Never moved automatically if external. |
| **Operational telemetry & locks** | `traces.db`, logs, PID/lock files | `src/index.js`, `scripts/entry-ctl.sh` | Ephemeral / rotatable | Stored in `<root>/shared/run` and `<root>/shared/logs`. Safe to rotate or recreate. |
| **Books first-run setup secret** | `<Books DB directory>/.first-run-setup-token` | Books `writeFirstRunSetupTokenFile()` and `retireFirstRunSetupTokenFile()` in `src/models/ledger/db.js`; post-setup orchestration in `src/models/auth/auth.js` | One-time secret, private file (`0600`) | Created exclusively; existing entries are never overwritten or followed. After the administrator is committed, the token is unusable; its hash remains only as a cleanup-verification marker until the matching file is deleted or confirmed absent. Failed cleanup is warned and retried at startup. Legacy stale files without a hash are preserved for operator review. Catalog cleanup remains separate. |
| **Catalog first-run setup secret** | `DATA_DIR/.first-run-setup-token` | Catalog `writeNewCatalogFile()` | One-time secret, private file (`0600`) | Created exclusively beneath the verified DATA_DIR; existing entries are not replaced. Catalog token ownership/cleanup uses its separate guarded lifecycle. |
| **Release-owned files** | `src/`, `apps/`, `packages/`, `public/`, `scripts/`, `package.json`, `package-lock.json`, `node_modules/` | Installer (`npm ci --omit=dev`) | Immutable per release | Replaced atomically by swapping the `current` symlink. |
| **Developer & operator local files** | `.git/`, untracked notes, custom backups | Git / operator | Local-only | Never moved by blind dotfile globs. Refused if colliding with a conversion target. |

## 1.1 First-run setup-token publication and recovery

Books and Catalog use separate database/hash and filesystem paths. Both share one publication invariant: create the raw token file exclusively with private permissions before committing its SHA-256 hash. This ordering prevents a failed initial file write from leaving a newly committed, unrecoverable hash.

| Database state | Token-file state | Startup behaviour |
|---|---|---|
| No setup hash | No file | Generate or use the explicitly configured `ENTRY_SETUP_TOKEN`; publish exclusively, then commit its hash. |
| No setup hash | Existing private regular file | Validate file type, ownership and permissions; adopt its token and commit the hash. This recovers a stop/failure after file publication but before DB commit. |
| Matching setup hash | Matching private regular file | Keep the existing token and continue first-run setup. |
| Existing setup hash | File missing | Require `ENTRY_SETUP_TOKEN` to contain the original raw token; verify it against the stored hash, then recreate the file exclusively. |
| Existing setup hash | File exists but is unsafe or hash-mismatched | Fail closed. Do not overwrite, follow, rotate or invalidate the existing token. |

A missing-file recovery never treats a newly supplied, non-matching token as permission to rotate the hash. If the original raw token is unavailable, retain the database and token-related state for controlled recovery. Never clear the hash while delivery of the original token is uncertain. Token values must not appear in logs, issue comments, or diagnostic bundles.

## 1.2 Initial Administrator Bootstrap Configuration (#708)

Books initial-administrator credentials are optional, but if any bootstrap field is supplied the configuration must be complete and unambiguous. Validation runs before Books schema migration or other database mutation.

| Setting | Contract |
|---|---|
| `ENTRY_INITIAL_ADMIN_USERNAME` | Required with `ENTRY_INITIAL_ADMIN_PASSWORD`; 3–80 characters after trimming, with no whitespace. |
| `ENTRY_INITIAL_ADMIN_PASSWORD` | Required with the username; at least 10 characters and cannot be `admin`. Never log or include in diagnostics. |
| `ENTRY_INITIAL_ADMIN_NAME` | Optional; at most 80 characters. Defaults to the username when omitted or blank. |
| `ENTRY_INITIAL_ADMIN_EMAIL` | Optional; blank is allowed, otherwise maximum 120 characters and basic email syntax. Normalized to lowercase for bootstrap storage. |
| `ENTRY_INITIAL_ADMIN_MUST_CHANGE_PASSWORD` | Optional; accepts only `0` or `1`. |
| `ENTRY_ADMIN_USERNAME`, `ENTRY_ADMIN_PASSWORD` | Supported legacy aliases. They must be supplied together. If both legacy and new pairs are present, the trimmed usernames and exact passwords must match. |

An explicitly supplied `options.initialAdmin` object takes precedence over process environment values and must contain a complete username and password pair. It never falls through to environment credentials when incomplete. Username, email, and name validation share the ordinary Books account-creation rules. Partial pairs, conflicting aliases, invalid fields, and invalid password values fail closed with secret-safe errors before schema mutation. If no initial-admin fields are supplied, first-run setup-token mode remains unchanged.

## 1.3 Books Administrator Recovery and Books-to-Catalog Migration Policy (`#709`, `#710`, `#711`)

- **No silent startup promotion (`#709`):** `ensureAuthTables()` never grants `admin` to an existing user solely because zero administrators exist. Deliberate break-glass recovery uses `scripts/recover-books-admin.mjs` (`recoverBooksAdministrator`), which grants `admin_role = 'admin'` and writes an atomic `audit_logs` entry (`devdocs/security/books-administrator-recovery-policy.md`).
- **Catalog administrator eligibility (`#711`):** `selectEligibleLegacyCatalogAdmins()` selects only enabled legacy Books accounts with primary `role = 'admin'`. Books Admin Duty (`admin_role`) never conveys system-wide Catalog Administrator eligibility (`devdocs/security/books-to-catalog-admin-eligibility-policy.md`).
- **Catalog credential isolation (`#710`):** Eligible accounts carry over only their primary `users.password_hash` via `seedCatalogAdminFromHash()`. Books `admin_password_hash` is never copied or accepted by Catalog, blank hashes fail closed, and case-insensitive duplicates never overwrite existing `catalog_users` rows (`devdocs/security/books-to-catalog-admin-credential-mapping.md`).

## 2. Canonical Deployment Root and Immutable Release Layout (`AC-01.2`)

```text
<INSTALL_ROOT>/
├── current -> releases/<release-id>   # Atomic activation symlink
├── releases/
│   ├── <prev-release-id>/             # Immutable previous release (rollback target)
│   └── <release-id>/                  # Fresh checkout + npm ci --omit=dev
└── shared/
    ├── .env                           # Operator runtime configuration (0640)
    ├── data/                          # Default DATA_DIR when not external (0700)
    ├── logs/                          # Service stdout/stderr logs
    └── run/                           # PID files and conversion journal
```

- Launchers (`launchd`, user `systemd`, system-wide `systemd`, `scripts/entry-ctl.sh`) always point to `<INSTALL_ROOT>/current` and `<INSTALL_ROOT>/shared/.env`.

## 3. Safe Existing-Install Conversion Protocol (`AC-01.3`)

1. **Preflight and collision check:** Check that `<INSTALL_ROOT>/releases` and `<INSTALL_ROOT>/shared` do not collide with unexpected files or symlinks. Abort before mutating if a collision exists.
2. **Backup and journal:** Record a durable conversion journal in `<INSTALL_ROOT>/shared/run/conversion.json` (`wx`, `0600`, `fsync`) before moving any in-place file.
3. **Stage new release:** Populate `<INSTALL_ROOT>/releases/<id>` and run `npm ci --omit=dev` inside the staged directory. Never change the live release in place.
4. **Atomic activation:** Point `<INSTALL_ROOT>/current` to the staged release via atomic symlink swap (`renameSync` of a temp symlink).
5. **Failure and rollback:** If staging fails before activation, remove only the failed staged release directory and leave the active release untouched.

## 4. Custom External `DATA_DIR` Preservation (`AC-01.4`)

- When `DATA_DIR` points outside `<INSTALL_ROOT>`, upgrades and conversions must keep that exact path untouched. Never copy, move, or rewrite external tenant data by default.
- Retired environment variables (`DB_PATH`, `ATTACHMENTS_DIR`) must never be used to infer `DATA_DIR`.

## 5. Configuration Precedence and Permissions (`AC-01.5`, `AC-01.6`, `AC-01.7`)

1. **Precedence order (highest to lowest):** Explicit CLI flags -> exported process environment -> `/etc/entry/entry.json` (Linux `--system`) -> `<shared>/.env` -> built-in defaults (`127.0.0.1:3000`).
2. **Permissions:** Release trees are read-only for the service account (`root:<svc-group>`, `0755`/`0644`). Only `DATA_DIR` (`0700`/`0600`), `shared/logs`, and `shared/run` are writable by the service user under `umask 0077`.
3. **Retention:** Retain the active release plus at least one previous known-good release for instant rollback. Never move or delete unknown operator dotfiles.

## 6. Transactional Release Manager and Verification Commands (`#693`, `#694`)

`scripts/release-manager.mjs` implements immutable release staging (`stageCandidateRelease`), atomic activation with deterministic rollback (`activateReleaseWithRollback`), and journaled in-place conversion (`convertInPlaceInstallLayout`).

```sh
NODE_ENV=test node --test test/scripts/operator-state-layout-contract.test.js test/scripts/transactional-release-upgrade.test.js test/scripts/installer-npm-ci-contract.test.js
```
