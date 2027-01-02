# Installing & Deploying Entry

This guide covers installing, configuring, updating, backing up, and running **Entry** on a local **macOS** or **Linux** machine.

---

## Prerequisites

- **Node.js:** the existing ≥22.5 installer check is known to be too low for all currently used SQLite APIs. Use the repository's pinned **26.13.1** while the formal minimum is being audited; see [Supported Platforms & Component Compatibility](docs/supported-platforms.md).

See [Supported Platforms & Component Compatibility](docs/supported-platforms.md) for the current compatibility inventory, tested environments, and known support gaps. The installer and startup scripts still enforce the old 22.5 check; correcting that preflight is part of the tracked runtime-contract work.
- **git**
- *(Optional, for local offline Receipt OCR)* **Tesseract** and **Poppler**:
  - **macOS:** `brew install tesseract poppler`
  - **Ubuntu / Debian:** `sudo apt install tesseract-ocr poppler-utils`

---

## Option 1: One-Command Installer (Recommended)

Run the automated installer script to clone (or update) Entry, install dependencies, configure `.env`, and register the auto-starting background service (`launchd` on macOS, `systemd` on Linux):

```bash
curl -fsSL https://raw.githubusercontent.com/chrissherlock/entry/main/scripts/install-entry.sh | bash
```

### Installer Options

If you clone the repo first (or download `scripts/install-entry.sh`), you can customize the install:

```bash
# Default install into ~/entry on http://localhost:3000
./scripts/install-entry.sh

# Allow other devices on your home Wi-Fi/LAN to connect
./scripts/install-entry.sh --port 3000 --lan

# Custom install path and separate data directory
./scripts/install-entry.sh --dir ~/apps/entry --data-dir ~/Documents/entry-data

# Linux system-wide systemd service (starts on boot for all users)
sudo ./scripts/install-entry.sh --system

# Only when an explicit, supported deployment-schema upgrade is required:
sudo ./scripts/install-entry.sh --system --migrate-config

# Skip installing optional OCR packages
./scripts/install-entry.sh --no-ocr
```

#### Deployment configuration and scripts reference

System-wide installation policy is stored in the versioned configuration file `/etc/entry/entry.json`. It is separate from the runtime environment file (default `/etc/entry/entry.env`): deployment configuration describes installation roots, service identity, storage locations and service/runtime deployment settings; the environment file retains application runtime settings and secrets. The generated systemd unit and `start-entry.sh` both consume that validated configuration: the service account, environment-file path, data directory, host, port and Node environment are kept consistent, and the systemd writable-path sandbox is limited to the configured data directory. The service identity must be a dedicated non-root user/group. The runtime environment file is root-owned, readable by that service group only, and checked before unit activation. The installer generates distinct high-entropy `ENTRY_IDENTITY_SECRET` and `ENTRY_INTERNAL_DISPATCH_SECRET` values when missing, preserves existing operator secrets, never prints values, and production startup fails closed when these secrets are missing, weak or shared. Back up environment files and Catalog databases as protected secret material. The installer validates existing deployment configuration before updating code, and creates or updates it before npm lifecycle scripts. On first configuration it imports legacy `DATA_DIR` and non-secret `HOST`, `PORT` and `NODE_ENV` settings without executing `.env` or copying secrets into deployment JSON. Subsequent runs preserve operator settings unless an explicit supported override is supplied. Schema upgrades are never applied silently. To explicitly apply a supported deployment-config schema migration before an update, run `sudo ./scripts/install-entry.sh --system --migrate-config`; inspect first with `sudo node scripts/migrate-deployment-config.mjs --file /etc/entry/entry.json --dry-run`. Version 1 is currently a no-op until a later schema migration is registered. See the [Entry Deployment Configuration design](docs/deployment-configuration.md) for the contract and migration approach, and the [Deployment Scripts and System-wide Installation guide](docs/deployment-scripts.md) for script responsibilities, migration backups and rollback. Implementation is tracked by [#762](https://github.com/chrissherlock/entry/issues/762); migration of existing data/configuration is tracked by [#761](https://github.com/chrissherlock/entry/issues/761).

#### System-wide install tree safety

For `sudo ./scripts/install-entry.sh --system`, the installer creates the
default release installation at `/opt/entry` and uses `/var/lib/entry` for
persistent application data unless an existing deployment config or a one-time legacy import of `DATA_DIR` selects another location. `DB_PATH` is retired and is not used to select storage. New installations write `/etc/entry/entry.json` and `/etc/entry/entry.env` outside the release tree. The release tree remains
root-owned and read-only to the service account. On an update, it checks the existing
tree before running Git or npm: every entry must be owned by root, must not be
group- or other-writable, and must not contain symbolic links or special
filesystem entries. This keeps the service account from being able to replace
code that systemd executes.

The installer deliberately does **not** recursively change ownership or
permissions on an existing checkout. If the preflight refuses an existing
tree, do not work around it by blindly running `chown -R` or `chmod -R`.
Review local changes and operator files, then prepare a separate root-owned
system-wide installation or deliberately migrate the checkout. Older
installations with data in `<install-root>/src/data` and no explicit data-path
setting are detected before Git/npm updates and the installer stops rather
than silently switching to an empty `/var/lib/entry`. Complete the explicit,
verified migration tracked in [issue #761](https://github.com/chrissherlock/entry/issues/761)
before upgrading such an installation. An explicit
`--dir` path is subject to the same checks; its parent directories must also
be traversable by the configured service account.

### Re-running the installer with configuration options

When an existing installation is re-run with `--port`, `--host`, `--lan`, or
`--data-dir`, the installer updates only the corresponding `.env` setting.
All other operator-managed entries—including secrets, service URLs, security
settings, OCR options, comments, and settings added by later Entry versions—
are retained. Repeated occurrences of an overridden key are all updated so
shell evaluation cannot silently select an older duplicate.

Installer command-line options take precedence for the keys explicitly
specified on that invocation. Unspecified keys retain their existing `.env`
values; installer defaults are used only when creating a new `.env` file.
The installer reports changed key names, never their values.

Environment updates are written through a same-directory temporary file and
atomic rename. Existing `.env` permissions are retained; a newly created
configuration file is restricted to the installing user's read/write access
(mode `0600`). Symlinked or non-regular `.env` paths are rejected rather
than replaced.

---

## Option 2: Manual Installation

1. **Clone the repository and install dependencies:**
   ```bash
   git clone https://github.com/chrissherlock/entry.git ~/entry
   cd ~/entry
   npm install
   ```

2. **(Optional) Configure `.env`:**
   ```bash
   cp deploy/entry.env.example .env
   ```
   For an immutable/versioned deployment, keep operator settings outside the release tree by selecting the file before installation:
   ```bash
   mkdir -p "$HOME/.config/entry"
   cp deploy/entry.env.example "$HOME/.config/entry/entry.env"
   chmod 600 "$HOME/.config/entry/entry.env"
   ENTRY_ENV_FILE="$HOME/.config/entry/entry.env" bash scripts/install-entry.sh
   ```
   The installer persists this path in the LaunchAgent/systemd service definition. `ENTRY_ENV_FILE` is a launcher/installer setting and must not be placed inside the environment file itself. If an existing repository `.env` is present and the external file does not yet exist, the installer copies it without deleting the original; the external file becomes authoritative. User-mode environment files are owned by the service user and restricted to mode `0600`; system-wide files are root-owned and group-readable (`0640`).

   Edit the selected runtime environment file (`.env` by default, or the external path above) as needed:
   - `PORT=3000` — HTTP port
   - `HOST=127.0.0.1` — localhost only (or `0.0.0.0` for LAN access)
   - `DATA_DIR=/path/to/entry-data` — optional custom directory for `catalog.db` and `systems/`

3. **Run in the foreground (testing/development):**
   ```bash
   npm start        # shared .env/runtime-mode configuration; production by default
   npm run dev      # shared .env configuration; explicit development watch mode
   ```

   All launch methods share one configuration precedence contract: explicit service-manager/inherited values override `.env`; `.entry-runtime-mode` controls `NODE_ENV` when the service manager has not explicitly set it; built-in defaults apply last. System-wide deployments use `/etc/entry/entry.json` for deployment-owned settings. See [Runtime configuration and launch precedence](docs/deployment-scripts.md#runtime-configuration-and-launch-precedence).

4. **Install as an auto-starting background service:**
   - **macOS (`launchd` LaunchAgent):**
     ```bash
     ./scripts/install-service.sh
     ```
   - **Linux (user `systemd` service):**
     ```bash
     ./scripts/install-service.sh
     loginctl enable-linger "$USER"   # optional: start at boot before login
     ```
   - **Linux (system-wide `systemd` service):**
     ```bash
     sudo ./scripts/install-service.sh --system
     ```

---

## First Login & Security

Fresh installations **never** provision predictable default `admin/admin` credentials. Normal sign-in is blocked until an initial named Administrator account is created through one of two secure paths:

### Path A: Interactive First-Run Setup (Default)

1. Start Entry and locate the one-time setup token written with `0600` permissions to your data directory:
   ```bash
   cat ~/entry/src/data/.first-run-setup-token
   ```
   *(For a fresh system-wide installation, use `/var/lib/entry/.first-run-setup-token`; for an explicitly configured location, use `<DATA_DIR>/.first-run-setup-token`.)*
2. Open **`http://localhost:3000`** in your browser — Entry automatically displays the **First-Run Administrator Setup** screen.
3. Paste the one-time setup token and enter your personal named administrator details (Full Name, Username, and a strong password of at least 10 characters).
4. Once submitted, Entry stores only the salted password hash, deletes `.first-run-setup-token`, clears the setup token hash from SQLite, and signs you in to the **Catalog & Systems** dashboard where you can create bookkeeping systems (each with its own named Break-Glass Administrator).

### Path B: Non-Interactive / Automated Deployment

For scripted or container deployments, supply your initial named administrator credentials via environment variables on first boot (never commit secrets to version control):

```bash
ENTRY_INITIAL_ADMIN_USERNAME=chris.sherlock \
ENTRY_INITIAL_ADMIN_NAME="Chris Sherlock" \
ENTRY_INITIAL_ADMIN_PASSWORD="<strong-unique-password>" \
npm start
```

- Passwords must be at least 10 characters and cannot be `"admin"`.
- Setup secrets and passwords are never written to structured logs or admin diagnostics.

- The username must be 3–80 characters with no whitespace. The optional email must be a valid address of at most 120 characters; the optional name is limited to 80 characters.
- If any initial-admin environment setting is supplied, provide the complete username/password pair. Partial settings fail startup instead of silently switching to setup-token mode.
- The legacy `ENTRY_ADMIN_USERNAME` / `ENTRY_ADMIN_PASSWORD` pair remains supported. If both legacy and `ENTRY_INITIAL_ADMIN_*` credential pairs are set, they must match; conflicting pairs are rejected.
- `ENTRY_INITIAL_ADMIN_MUST_CHANGE_PASSWORD`, when set, must be `0` or `1`.
- Optionally pass `ENTRY_SETUP_TOKEN=<high-entropy-secret>` if you want to pre-provision the one-time browser setup token.

---

## Managing the Service

```bash
./scripts/start-entry.sh status          # Check if Entry is running and show PID/URL
./scripts/start-entry.sh restart         # Gracefully restart Entry (service or port process)
./scripts/start-entry.sh stop            # Stop Entry gracefully
./scripts/install-service.sh --status    # Detailed launchd / systemd service status
./scripts/install-service.sh --restart   # Restart the installed launchd / systemd service
./scripts/install-service.sh --uninstall # Stop and remove the startup service
```

---

## Updating Entry

Re-run the installer script, or pull manually:

```bash
cd ~/entry
git pull --ff-only origin main
npm install
./scripts/start-entry.sh restart
```

---

## Data Layout & Backups

All persistent data lives inside the configured `DATA_DIR`. The default is `<install-root>/src/data` for developer/user installs and `/var/lib/entry` for system-wide installs:

```text
data/
├── catalog.db                  # Catalog admins, global defaults & system registry
└── systems/
    ├── default.db              # Standalone SQLite DB for "Default"
    ├── default/attachments/    # Receipts & PDFs for "Default"
    ├── <slug>.db               # Standalone SQLite DB for each additional system
    └── <slug>/attachments/     # Receipts & PDFs for that system
```

- **One-Click Per-System Backup:** Sign into **System Administration Only (Catalog Admin)** (`/systems`) and click **Backup (.zip)** next to any system. This downloads a portable `.zip` archive containing a consistent SQLite snapshot (`<slug>.db`), its `attachments/` folder, and `manifest.json`.
- **Full Server Backup:** Stop Entry (or back up via Time Machine / rsync) and copy the entire `data/` directory.
