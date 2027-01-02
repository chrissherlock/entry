#!/usr/bin/env bash
# One-command installer & updater for Entry (Double-Entry Bookkeeping) on macOS and Linux.
# Clones (or updates) Entry, installs dependencies, configures .env, installs the background
# startup service (launchd on macOS / systemd on Linux), and verifies the server is live.
#
# Usage:
#   ./scripts/install-entry.sh [options]
#
# Options:
#   --dir <path>       Install directory (default: $HOME/entry)
#   --port <number>    HTTP port (default: 3000)
#   --host <addr>      Bind address (default: 127.0.0.1)
#   --lan              Bind to 0.0.0.0 so other devices on your local network can connect
#   --data-dir <path>  Custom directory for catalog.db and per-system SQLite databases
#   --repo <url>       Git repository URL (default: https://github.com/chrissherlock/entry.git)
#   --system           Install system-wide systemd service (Linux only, run with sudo)
#   --migrate-config   Explicitly apply supported deployment config schema upgrades
#   --no-ocr           Skip installing optional local Receipt OCR tools (tesseract/poppler)
#   -h, --help         Show this help message

set -euo pipefail

INSTALLER_DIR="$(cd -P "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DEPLOYMENT_CONFIG="/etc/entry/entry.json"
CONFIG_PRESENT="false"
CONFIG_JSON=""
CONFIG_SERVICE_USER=""
CONFIG_SERVICE_GROUP=""

REPO_URL="https://github.com/chrissherlock/entry.git"
INSTALL_DIR="$HOME/entry"
PORT="3000"
HOST="127.0.0.1"
NODE_ENV="production"
DATA_DIR=""
SYSTEM_WIDE="false"
INSTALL_OCR="true"
PORT_SET="false"
HOST_SET="false"
DATA_DIR_SET="false"
DIR_SET="false"
FRESH_SYSTEM_INSTALL="false"
DATA_DIR_RESOLVED="false"
MIGRATE_CONFIG="false"
NODE_BIN_OVERRIDE_SET="false"
[[ -n "${NODE_BIN:-}" ]] && NODE_BIN_OVERRIDE_SET="true"
NPM_BIN_OVERRIDE_SET="false"
[[ -n "${NPM_BIN:-}" ]] && NPM_BIN_OVERRIDE_SET="true"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --dir) INSTALL_DIR="$2"; DIR_SET="true"; shift 2 ;;
    --port) PORT="$2"; PORT_SET="true"; shift 2 ;;
    --host) HOST="$2"; HOST_SET="true"; shift 2 ;;
    --lan) HOST="0.0.0.0"; HOST_SET="true"; shift ;;
    --data-dir) DATA_DIR="$2"; DATA_DIR_SET="true"; shift 2 ;;
    --repo) REPO_URL="$2"; shift 2 ;;
    --system) SYSTEM_WIDE="true"; shift ;;
    --migrate-config) MIGRATE_CONFIG="true"; shift ;;
    --no-ocr) INSTALL_OCR="false"; shift ;;
    -h|--help)
      sed -n '2,19p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      echo "Run with --help for usage." >&2
      exit 2
      ;;
  esac
done

OS_NAME="$(uname -s)"

# A system-wide unit runs as the invoking sudo user, never as root. Keep the
# deployment tree outside root's home and make that choice before cloning.
if [[ "$SYSTEM_WIDE" == "true" ]]; then
  if [[ "$OS_NAME" != "Linux" ]]; then
    echo "Error: --system is supported only on Linux." >&2
    exit 1
  fi
  if [[ "$(id -u)" -ne 0 ]]; then
    echo "Error: --system must be run with sudo/root." >&2
    exit 1
  fi
  if [[ -z "${SUDO_USER:-}" || "$SUDO_USER" == "root" ]]; then
    echo "Error: --system requires sudo from a non-root account so the service user is unambiguous." >&2
    exit 1
  fi
  if [[ "$DIR_SET" == "false" ]]; then
    INSTALL_DIR="/opt/entry"
  fi
fi

echo "==> Entry Local Deployment Installer ($OS_NAME)"
echo "    Install directory : $INSTALL_DIR"
echo "    Listen address    : http://${HOST}:${PORT}"
if [[ -n "$DATA_DIR" ]]; then
  echo "    Data directory    : $DATA_DIR"
fi
echo ""

# 1. Verify git
if ! command -v git >/dev/null 2>&1; then
  echo "Error: git is required. Install git and re-run this script." >&2
  exit 1
fi

# 2. Verify Node.js >= 22.5 with built-in node:sqlite
check_node() {
  local bin
  bin="${NODE_BIN:-$(command -v node || true)}"
  if [[ -z "$bin" ]]; then
    return 1
  fi
  "$bin" -e "import('node:sqlite').catch(() => process.exit(1))" >/dev/null 2>&1
}

if ! check_node; then
  if [[ "$OS_NAME" == "Darwin" ]] && command -v brew >/dev/null 2>&1; then
    echo "==> Node.js (>= 22.5 with node:sqlite) not found. Installing via Homebrew..."
    brew install node
  else
    echo "Error: Node.js >= 22.5 (with built-in node:sqlite) is required." >&2
    echo "Install Node.js 22.5+ (https://nodejs.org or via nvm/brew) and re-run." >&2
    exit 1
  fi
fi

NODE_BIN="${NODE_BIN:-$(command -v node)}"
if [[ ! -x "$NODE_BIN" ]]; then
  echo "Error: selected Node.js executable is not executable: $NODE_BIN" >&2
  exit 1
fi
NODE_BIN_DIR="$(cd -P "$(dirname "$NODE_BIN")" && pwd)"
PATH="$NODE_BIN_DIR:$PATH"
export NODE_BIN PATH
if [[ "$MIGRATE_CONFIG" == "true" && "$SYSTEM_WIDE" != "true" ]]; then
  echo "Error: --migrate-config is only valid with --system." >&2
  exit 2
fi

if [[ "$SYSTEM_WIDE" == "true" ]] && "$NODE_BIN" -e 'process.exit(process.argv[1].includes(String.fromCharCode(92)) ? 0 : 1)' "$INSTALL_DIR"; then
  echo "Error: the system-wide installation root cannot contain backslashes because Node.js ESM cannot load scripts from such file URLs." >&2
  exit 1
fi
# Load and validate persistent system-wide settings before touching an
# existing checkout. The validated config owns install root, service identity,
# storage and runtime defaults; explicit CLI options are applied later.
if [[ "$SYSTEM_WIDE" == "true" && ( -e "$DEPLOYMENT_CONFIG" || -L "$DEPLOYMENT_CONFIG" ) ]]; then
  CONFIG_READER="$INSTALLER_DIR/read-deployment-config.mjs"
  if [[ ! -f "$CONFIG_READER" ]]; then CONFIG_READER="$INSTALL_DIR/scripts/read-deployment-config.mjs"; fi
  if [[ ! -f "$CONFIG_READER" ]]; then
    echo "Error: deployment config exists but the shared reader is unavailable; refusing update." >&2
    exit 1
  fi
  CONFIG_JSON="$("$NODE_BIN" "$CONFIG_READER" --file "$DEPLOYMENT_CONFIG" --require-root-owner)" || {
    echo "Error: existing deployment configuration is invalid; refusing update." >&2
    exit 1
  }
  CONFIG_ROOT="$(printf '%s' "$CONFIG_JSON" | "$NODE_BIN" -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(JSON.parse(s).installation.root))')"
  if "$NODE_BIN" -e 'process.exit(process.argv[1].includes(String.fromCharCode(92)) ? 0 : 1)' "$CONFIG_ROOT"; then
    echo "Error: configured installation.root cannot contain backslashes because Node.js ESM cannot load scripts from such file URLs." >&2
    exit 1
  fi
  if [[ "$DIR_SET" == "true" ]]; then
    REQUESTED_ROOT="$(cd -P "$(dirname "$INSTALL_DIR")" && pwd)/$(basename "$INSTALL_DIR")"
    if [[ "$REQUESTED_ROOT" != "$CONFIG_ROOT" ]]; then
      echo "Error: --dir conflicts with the existing deployment config root ($CONFIG_ROOT)." >&2
      exit 1
    fi
  else
    INSTALL_DIR="$CONFIG_ROOT"
  fi
  CONFIG_SERVICE_USER="$(printf '%s' "$CONFIG_JSON" | "$NODE_BIN" -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(JSON.parse(s).service.user))')"
  CONFIG_SERVICE_GROUP="$(printf '%s' "$CONFIG_JSON" | "$NODE_BIN" -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(JSON.parse(s).service.group))')"
  if [[ "$CONFIG_SERVICE_USER" == "root" || "$CONFIG_SERVICE_GROUP" == "root" ]]; then
    echo "Error: system-wide Entry must run under the configured non-root service user and group." >&2
    exit 1
  fi
  if ! id "$CONFIG_SERVICE_USER" >/dev/null 2>&1 || ! getent group "$CONFIG_SERVICE_GROUP" >/dev/null 2>&1; then
    echo "Error: configured service user/group do not exist; refusing update." >&2
    exit 1
  fi
  if [[ "$DATA_DIR_SET" != "true" ]]; then
    DATA_DIR="$(printf '%s' "$CONFIG_JSON" | "$NODE_BIN" -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(JSON.parse(s).storage.dataDirectory))')"
  fi
  if [[ "$DATA_DIR_SET" == "true" ]]; then
    CONFIG_DATA_DIR="$(printf '%s' "$CONFIG_JSON" | "$NODE_BIN" -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(JSON.parse(s).storage.dataDirectory))')"
    REQUESTED_DATA_DIR="$("$NODE_BIN" -e 'const path=require("node:path"); process.stdout.write(path.resolve(process.argv[1], process.argv[2]))' "$INSTALL_DIR" "$DATA_DIR")"
    if [[ "$REQUESTED_DATA_DIR" != "$CONFIG_DATA_DIR" ]]; then
      echo "Error: changing the configured data directory requires the explicit verified migration workflow; refusing update." >&2
      exit 1
    fi
  fi
  ENV_FILE="$(printf '%s' "$CONFIG_JSON" | "$NODE_BIN" -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(JSON.parse(s).storage.environmentFile))')"
  if [[ "$HOST_SET" != "true" ]]; then
    HOST="$(printf '%s' "$CONFIG_JSON" | "$NODE_BIN" -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(JSON.parse(s).runtime.host))')"
  fi
  if [[ "$PORT_SET" != "true" ]]; then
    PORT="$(printf '%s' "$CONFIG_JSON" | "$NODE_BIN" -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(String(JSON.parse(s).runtime.port)))')"
  fi
  NODE_ENV="$(printf '%s' "$CONFIG_JSON" | "$NODE_BIN" -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(JSON.parse(s).runtime.nodeEnvironment))')"
  CONFIG_PRESENT="true"
fi

# Check the selected install-root parent chain as the actual service identity
# before any clone/update or mkdir. Ancestors are never repaired automatically.
if [[ "$SYSTEM_WIDE" == "true" ]]; then
  SVC_USER="${CONFIG_SERVICE_USER:-$SUDO_USER}"
  SVC_GROUP="${CONFIG_SERVICE_GROUP:-$(id -gn "$SVC_USER")}"
  if [[ "$SVC_USER" == "root" || "$SVC_GROUP" == "root" ]] || ! id "$SVC_USER" >/dev/null 2>&1 || ! getent group "$SVC_GROUP" >/dev/null 2>&1; then
    echo "Error: cannot resolve the configured non-root service user for install-path preflight." >&2
    exit 1
  fi
  # The release-matched path validator runs from the temporary staging checkout below.
fi

# Stage the exact release source and run its own read-only DATA_DIR verifier
# before touching the real checkout, deployment config, permissions, packages or service.
if [[ "$SYSTEM_WIDE" == "true" ]]; then
  PREFLIGHT_REPO_URL="$REPO_URL"
  EXISTING_CHECKOUT="false"
  if [[ -d "$INSTALL_DIR/.git" ]]; then
    EXISTING_CHECKOUT="true"
    PREFLIGHT_REPO_URL="$(git -C "$INSTALL_DIR" remote get-url origin)"
  fi
  PREFLIGHT_ROOT="$(mktemp -d "${TMPDIR:-/tmp}/entry-data-preflight.XXXXXX")"
  trap 'rm -rf "$PREFLIGHT_ROOT"' EXIT
  PREFLIGHT_DIR="$PREFLIGHT_ROOT/source"
  if [[ "$EXISTING_CHECKOUT" == "true" ]]; then
    git clone --branch main --single-branch "$PREFLIGHT_REPO_URL" "$PREFLIGHT_DIR"
  else
    git clone "$PREFLIGHT_REPO_URL" "$PREFLIGHT_DIR"
  fi
  PREFLIGHT_REF="$(git -C "$PREFLIGHT_DIR" symbolic-ref --short HEAD)"
  PREFLIGHT_SHA="$(git -C "$PREFLIGHT_DIR" rev-parse HEAD)"
  if [[ ! -f "$PREFLIGHT_DIR/scripts/validate-system-install-path.mjs" ]]; then
    echo "Error: staged release does not contain the required system install-path validator; refusing installation." >&2
    exit 1
  fi
  "$NODE_BIN" "$PREFLIGHT_DIR/scripts/validate-system-install-path.mjs" \
    --install-dir "$INSTALL_DIR" --service-user "$SVC_USER" --service-group "$SVC_GROUP"
  if [[ ! -f "$PREFLIGHT_DIR/scripts/preflight-system-data-dir.mjs" ]]; then
    echo "Error: staged release does not contain the required DATA_DIR preflight helper; refusing installation." >&2
    exit 1
  fi
  SVC_USER="${CONFIG_SERVICE_USER:-$SUDO_USER}"
  SVC_GROUP="${CONFIG_SERVICE_GROUP:-$(id -gn "$SVC_USER")}"
  PREFLIGHT_ARGS=(--config-file "$DEPLOYMENT_CONFIG" --install-root "$INSTALL_DIR"
    --legacy-env-file "$INSTALL_DIR/.env" --service-user "$SVC_USER" --service-group "$SVC_GROUP")
  if [[ "$DATA_DIR_SET" == "true" ]]; then PREFLIGHT_ARGS+=(--data-dir "$DATA_DIR"); fi
  echo "==> Verifying system-wide DATA_DIR trust before installation changes..."
  "$NODE_BIN" "$PREFLIGHT_DIR/scripts/preflight-system-data-dir.mjs" "${PREFLIGHT_ARGS[@]}"
  echo "    Preflight release: $PREFLIGHT_SHA ($PREFLIGHT_REF)"

  # An explicitly requested schema migration is applied only after the data
  # path has passed the release-matched trust preflight.
  if [[ "$MIGRATE_CONFIG" == "true" ]]; then
    if [[ ! -e "$DEPLOYMENT_CONFIG" && ! -L "$DEPLOYMENT_CONFIG" ]]; then
      echo "Error: --migrate-config requires an existing $DEPLOYMENT_CONFIG." >&2
      exit 1
    fi
    CONFIG_MIGRATOR="$PREFLIGHT_DIR/scripts/migrate-deployment-config.mjs"
    if [[ ! -f "$CONFIG_MIGRATOR" ]]; then
      echo "Error: deployment config migration helper is missing; refusing to mutate the installation." >&2
      exit 1
    fi
    echo "==> Applying the explicitly requested deployment config schema migration..."
    "$NODE_BIN" "$CONFIG_MIGRATOR" --file "$DEPLOYMENT_CONFIG" --apply || {
      echo "Error: deployment config migration failed; installation has not been updated." >&2
      exit 1
    }
  fi
fi

echo "==> Using Node.js $("$NODE_BIN" -v) at $NODE_BIN"

# 3. Optionally install local Receipt OCR dependencies (tesseract + poppler)
if [[ "$INSTALL_OCR" == "true" ]]; then
  if ! command -v tesseract >/dev/null 2>&1 || ! command -v pdftoppm >/dev/null 2>&1; then
    if [[ "$OS_NAME" == "Darwin" ]] && command -v brew >/dev/null 2>&1; then
      echo "==> Installing optional Receipt OCR tools (tesseract, poppler) via Homebrew..."
      brew install tesseract poppler || echo "    (Skipped OCR tools — Entry still works without them)"
    elif [[ "$OS_NAME" == "Linux" ]] && command -v apt-get >/dev/null 2>&1 && [[ "$(id -u)" -eq 0 ]]; then
      echo "==> Installing optional Receipt OCR tools (tesseract-ocr, poppler-utils) via apt..."
      apt-get update -qq && apt-get install -y -qq tesseract-ocr poppler-utils || true
    else
      echo "==> Tip: Install 'tesseract' and 'poppler' later if you want local Receipt OCR."
    fi
  else
    echo "==> Local Receipt OCR tools (tesseract + poppler) already installed."
  fi
fi

# 4. Clone or update repository
if [[ "$SYSTEM_WIDE" == "true" && -e "$INSTALL_DIR" ]]; then
  # Never repair an existing operator checkout with recursive chown/chmod. It
  # may contain local files, credentials or links. Refuse it unless every
  # entry is root-owned and not group/other-writable before Git/npm can mutate it.
  if [[ -L "$INSTALL_DIR" || ! -d "$INSTALL_DIR" ]]; then
    echo "Error: system-wide install path must be a real directory, not a symlink or file: $INSTALL_DIR" >&2
    exit 1
  fi
  UNSAFE_OWNER="$(find "$INSTALL_DIR" ! -user root -print -quit)"
  if [[ -n "$UNSAFE_OWNER" ]]; then
    echo "Error: system-wide install contains a path not owned by root: $UNSAFE_OWNER" >&2
    echo "Refusing to change ownership of an existing checkout. Move it aside or prepare a root-owned install tree, then retry." >&2
    exit 1
  fi
  UNSAFE_MODE="$(find "$INSTALL_DIR" -perm -0022 -print -quit)"
  if [[ -n "$UNSAFE_MODE" ]]; then
    echo "Error: system-wide install contains a group- or other-writable path: $UNSAFE_MODE" >&2
    echo "Refusing to change permissions on an existing checkout. Correct the path deliberately, then retry." >&2
    exit 1
  fi
  UNSAFE_LINK="$(find "$INSTALL_DIR" -type l -print -quit)"
  if [[ -n "$UNSAFE_LINK" ]]; then
    echo "Error: system-wide install contains a symbolic link: $UNSAFE_LINK" >&2
    echo "Refusing to update a tree whose contents may resolve outside the install directory." >&2
    exit 1
  fi
  UNSAFE_TYPE="$(find "$INSTALL_DIR" ! -type f ! -type d ! -type l -print -quit)"
  if [[ -n "$UNSAFE_TYPE" ]]; then
    echo "Error: system-wide install contains an unsupported filesystem entry: $UNSAFE_TYPE" >&2
    exit 1
  fi
fi

# Validate an explicit path before Git or npm can mutate the installation.
# For an existing installation, also resolve its current .env before pulling
# updates; malformed configuration must not be discovered only after mutation.
if [[ "$SYSTEM_WIDE" == "true" && "$CONFIG_PRESENT" != "true" ]]; then
  if [[ "$DATA_DIR_SET" == "true" ]]; then
    "$NODE_BIN" -e '
      const path = require("node:path");
      const value = process.argv[1];
      if (!value || !value.trim() || /[\r\n\0]/.test(value)) {
        console.error("Invalid --data-dir: expected a non-empty path without control characters");
        process.exit(1);
      }
      const resolved = path.resolve(process.argv[2], value);
      if (resolved === path.parse(resolved).root) {
        console.error("Invalid --data-dir: filesystem root is not a valid data directory");
        process.exit(1);
      }
    ' "$DATA_DIR" "$INSTALL_DIR"
  fi
  if [[ "$DATA_DIR_SET" == "true" ]]; then
    if [[ -f "$INSTALL_DIR/.env" ]]; then
      if [[ ! -f "$INSTALL_DIR/scripts/resolve-data-dir.mjs" ]]; then
        echo "Error: cannot safely preflight the existing .env; scripts/resolve-data-dir.mjs is missing." >&2
        exit 1
      fi
      DATA_DIR="$("$NODE_BIN" "$INSTALL_DIR/scripts/resolve-data-dir.mjs" --install-dir "$INSTALL_DIR" --environment-file "$INSTALL_DIR/.env" --data-dir "$DATA_DIR")"
      DATA_DIR_RESOLVED="true"
    else
      DATA_DIR="$( "$NODE_BIN" -e 'const path=require("node:path"); process.stdout.write(path.resolve(process.argv[1], process.argv[2]))' "$INSTALL_DIR" "$DATA_DIR" )"
      DATA_DIR_RESOLVED="true"
    fi
    if [[ -f "$INSTALL_DIR/.env" ]]; then
      "$NODE_BIN" --input-type=module - "$INSTALL_DIR" "$DATA_DIR" <<'NODE'
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const installDir = process.argv[2];
const requested = path.resolve(installDir, process.argv[3]);
const helperUrl = pathToFileURL(path.join(installDir, 'scripts', 'read-env-file.mjs')).href;
const { readEnvPathSettings } = await import(helperUrl);
const settings = readEnvPathSettings(path.join(installDir, '.env'));
if (Object.hasOwn(settings, 'DATA_DIR')) {
  const { resolveDataDirectory } = await import(pathToFileURL(path.join(installDir, 'scripts', 'resolve-data-dir.mjs')).href);
  const existing = resolveDataDirectory({ installDir, envSettings: settings });
  if (existing !== requested) {
    console.error('The existing configured data directory is ' + existing + '. Changing it to ' + requested + ' requires the explicit verified migration workflow.');
    process.exit(1);
  }
}
NODE
    fi

    if "$NODE_BIN" --input-type=module - "$INSTALL_DIR" <<'NODE'
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const installDir = process.argv[2];
const envPath = path.join(installDir, '.env');
let settings = {};
if (fs.existsSync(envPath)) {
  const helper = pathToFileURL(path.join(installDir, 'scripts', 'read-env-file.mjs')).href;
  const { readEnvPathSettings } = await import(helper);
  settings = readEnvPathSettings(envPath);
}
if (Object.hasOwn(settings, 'DATA_DIR')) process.exit(0);
const legacy = path.join(installDir, 'src', 'data');
function containsPersistentEntry(directory) {
  let stat;
  try {
    stat = fs.lstatSync(directory);
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
  if (stat.isSymbolicLink() || !stat.isDirectory()) return true;
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const child = path.join(directory, entry.name);
    if (entry.isSymbolicLink() || entry.isFile()) return true;
    if (entry.isDirectory() && containsPersistentEntry(child)) return true;
    if (!entry.isDirectory() && !entry.isFile()) return true;
  }
  return false;
}
if (containsPersistentEntry(legacy)) {
  console.error('Legacy application data was found at ' + legacy + '.');
  console.error('The existing legacy data must be explicitly migrated; --data-dir does not bypass this safety check.');
  process.exit(23);
}
NODE
    then
      :
    else
      status=$?
      if [[ "$status" -eq 23 ]]; then
        echo "Error: existing data requires an explicit, verified migration before this upgrade can continue." >&2
      else
        echo "Error: could not safely inspect legacy data/configuration; refusing the upgrade." >&2
      fi
      exit 1
    fi
 else
    # Inspect existing configuration without executing .env. An explicitly
    # configured DATA_DIR remains authoritative; otherwise the old
    # application default is <install-root>/src/data. Detect meaningful legacy
    # data before Git/npm can mutate the checkout, then resolve the new
    # system-wide default only after the updated resolver has been pulled.
    if [[ -f "$INSTALL_DIR/.env" && ! -f "$INSTALL_DIR/scripts/read-env-file.mjs" ]]; then
      echo "Error: cannot safely inspect the existing .env; scripts/read-env-file.mjs is missing." >&2
      echo "Refusing to update an installation whose data-path settings cannot be read safely." >&2
      exit 1
    fi
    if "$NODE_BIN" --input-type=module - "$INSTALL_DIR" <<'NODE'
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const installDir = process.argv[2];
const envPath = path.join(installDir, '.env');
let settings = {};
if (fs.existsSync(envPath)) {
  const helper = pathToFileURL(path.join(installDir, 'scripts', 'read-env-file.mjs')).href;
  const { readEnvPathSettings } = await import(helper);
  settings = readEnvPathSettings(envPath);
}
if (Object.hasOwn(settings, 'DATA_DIR')) process.exit(0);
const legacy = path.join(installDir, 'src', 'data');
function containsPersistentEntry(directory) {
  let stat;
  try {
    stat = fs.lstatSync(directory);
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
  if (stat.isSymbolicLink() || !stat.isDirectory()) return true;
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const child = path.join(directory, entry.name);
    if (entry.isSymbolicLink() || entry.isFile()) return true;
    if (entry.isDirectory() && containsPersistentEntry(child)) return true;
    if (!entry.isDirectory() && !entry.isFile()) return true;
  }
  return false;
}
if (containsPersistentEntry(legacy)) {
  console.error('Legacy application data was found at ' + legacy + '.');
  console.error('The system-wide default is changing to /var/lib/entry. Do not continue until you have completed the explicit migration described in the deployment guide, or supplied an intentional external --data-dir.');
  process.exit(23);
}
NODE
    then
      :
    else
      status=$?
      if [[ "$status" -eq 23 ]]; then
        echo "Error: existing data requires an explicit, verified migration before this upgrade can continue." >&2
      else
        echo "Error: could not safely inspect legacy data/configuration; refusing the upgrade." >&2
      fi
      exit 1
    fi
  fi
fi

if [[ -d "$INSTALL_DIR/.git" ]]; then
  echo "==> Existing Entry installation found in $INSTALL_DIR — applying the preflighted release..."
  if [[ "$SYSTEM_WIDE" == "true" ]]; then
    git -C "$INSTALL_DIR" fetch "$PREFLIGHT_DIR" "$PREFLIGHT_REF"
    FETCHED_SHA="$(git -C "$INSTALL_DIR" rev-parse FETCH_HEAD)"
    if [[ "$FETCHED_SHA" != "$PREFLIGHT_SHA" ]]; then
      echo "Error: staged release changed before application; refusing update." >&2
      exit 1
    fi
    git -C "$INSTALL_DIR" merge --ff-only FETCH_HEAD
  else
    git -C "$INSTALL_DIR" pull --ff-only origin main
  fi
else
  echo "==> Cloning Entry into $INSTALL_DIR..."
  mkdir -p "$(dirname "$INSTALL_DIR")"
  if [[ "$SYSTEM_WIDE" == "true" ]]; then
    # New release files must not be writable by the service account or other users.
    # Final ownership and modes are applied after dependency installation below.
    umask 0027
    FRESH_SYSTEM_INSTALL="true"
    git clone --no-hardlinks "$PREFLIGHT_DIR" "$INSTALL_DIR"
    git -C "$INSTALL_DIR" remote set-url origin "$REPO_URL"
  else
    git clone "$REPO_URL" "$INSTALL_DIR"
  fi
fi

# Bootstrap or update the persistent deployment configuration after clone,
# but before npm lifecycle scripts, environment changes or service activation.
ENV_FILE="$INSTALL_DIR/.env"
if [[ "$SYSTEM_WIDE" != "true" && -n "${ENTRY_ENV_FILE:-}" ]]; then
  ENV_FILE="$ENTRY_ENV_FILE"
  if [[ "$ENV_FILE" != /* ]]; then ENV_FILE="$INSTALL_DIR/$ENV_FILE"; fi
fi
if [[ "$SYSTEM_WIDE" == "true" ]]; then
  SVC_USER="${CONFIG_SERVICE_USER:-$SUDO_USER}"
  SVC_GROUP="${CONFIG_SERVICE_GROUP:-$(id -gn "$SVC_USER")}"
  CONFIG_ARGS=(--file "$DEPLOYMENT_CONFIG" --install-root "$INSTALL_DIR"
    --service-user "$SVC_USER" --service-group "$SVC_GROUP"
    --legacy-env-file "$INSTALL_DIR/.env")
  if [[ "$DATA_DIR_SET" == "true" ]]; then CONFIG_ARGS+=(--data-dir "$DATA_DIR"); fi
  if [[ "$HOST_SET" == "true" ]]; then CONFIG_ARGS+=(--host "$HOST"); fi
  if [[ "$PORT_SET" == "true" ]]; then CONFIG_ARGS+=(--port "$PORT"); fi
  CONFIG_JSON="$("$NODE_BIN" "$INSTALL_DIR/scripts/write-deployment-config.mjs" "${CONFIG_ARGS[@]}")"
  DATA_DIR="$(printf '%s' "$CONFIG_JSON" | "$NODE_BIN" -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(JSON.parse(s).storage.dataDirectory))')"
  ENV_FILE="$(printf '%s' "$CONFIG_JSON" | "$NODE_BIN" -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(JSON.parse(s).storage.environmentFile))')"
  CONFIG_SERVICE_USER="$(printf '%s' "$CONFIG_JSON" | "$NODE_BIN" -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(JSON.parse(s).service.user))')"
  CONFIG_SERVICE_GROUP="$(printf '%s' "$CONFIG_JSON" | "$NODE_BIN" -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(JSON.parse(s).service.group))')"
  NODE_ENV="$(printf '%s' "$CONFIG_JSON" | "$NODE_BIN" -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(JSON.parse(s).runtime.nodeEnvironment))')"
  SVC_USER="$CONFIG_SERVICE_USER"
  SVC_GROUP="$CONFIG_SERVICE_GROUP"
  if [[ "$(dirname "$ENV_FILE")" == "/etc/entry" ]]; then
    chown "root:$SVC_GROUP" /etc/entry
    chmod 0750 /etc/entry
  fi
  echo "    Effective data directory: $DATA_DIR"
  if [[ "$DATA_DIR" == "/var/lib/entry" ]]; then
    echo "==> Provisioning the installer-managed system data directory..."
    "$NODE_BIN" "$INSTALL_DIR/scripts/provision-system-data-dir.mjs" \
      --data-dir "$DATA_DIR" --service-user "$SVC_USER" --service-group "$SVC_GROUP"
  else
    echo "==> Validating operator-managed external data directory access..."
    "$NODE_BIN" "$INSTALL_DIR/scripts/validate-external-data-dir.mjs" \
      --data-dir "$DATA_DIR" --service-user "$SVC_USER" --service-group "$SVC_GROUP"
  fi
fi
if [[ "$OS_NAME" == "Darwin" && "$SYSTEM_WIDE" != "true" ]]; then
  DATA_DIR_ARGS=(--install-dir "$INSTALL_DIR" --environment-file "$ENV_FILE")
  if [[ "$DATA_DIR_SET" == "true" ]]; then DATA_DIR_ARGS+=(--data-dir "$DATA_DIR"); fi
  echo "==> Verifying macOS user-mode DATA_DIR trust before runtime configuration changes..."
  DATA_DIR="$("$NODE_BIN" "$INSTALL_DIR/scripts/resolve-data-dir.mjs" "${DATA_DIR_ARGS[@]}")"
  VERIFY_DATA_DIR_ARGS=(--data-dir "$DATA_DIR")
  DEFAULT_DATA_DIR="$("$NODE_BIN" -e 'process.stdout.write(require("node:path").resolve(process.argv[1], "src", "data"))' "$INSTALL_DIR")"
  # A fresh checkout may not yet have the application-created default leaf.
  # Only that exact in-repository leaf may be absent; its existing parent chain
  # must still pass the full trust check and be writable by this user.
  if [[ "$DATA_DIR" == "$DEFAULT_DATA_DIR" && ! -e "$DATA_DIR" && ! -L "$DATA_DIR" ]]; then
    VERIFY_DATA_DIR_ARGS+=(--allow-missing-target)
  fi
  "$NODE_BIN" "$INSTALL_DIR/scripts/verify-macos-data-path-trust.mjs" "${VERIFY_DATA_DIR_ARGS[@]}"
fi

if [[ "$SYSTEM_WIDE" != "true" ]]; then
  ENTRY_ENV_FILE="$ENV_FILE"
  export ENTRY_ENV_FILE
  mkdir -p "$(dirname "$ENV_FILE")"
  if [[ -L "$ENV_FILE" || ( -e "$ENV_FILE" && ! -f "$ENV_FILE" ) ]]; then
    echo "Error: runtime environment path is a symlink or not a regular file: $ENV_FILE" >&2
    exit 1
  fi
  if [[ "$ENV_FILE" != "$INSTALL_DIR/.env" && ! -e "$ENV_FILE" && -e "$INSTALL_DIR/.env" ]]; then
    if [[ -L "$INSTALL_DIR/.env" || ! -f "$INSTALL_DIR/.env" ]]; then
      echo "Error: legacy repository .env is not a regular file; refusing to copy it." >&2
      exit 1
    fi
    cp -p "$INSTALL_DIR/.env" "$ENV_FILE"
    echo "Copied existing repository .env settings to external runtime file: $ENV_FILE"
    echo "The original .env is left untouched; the external file is now authoritative."
  fi
fi

# Resolve NODE_BIN from the effective runtime environment only when the
# installer invocation did not explicitly select one. Parse it as data; do not
# source .env during installation.
if [[ "$NODE_BIN_OVERRIDE_SET" != "true" && -f "$ENV_FILE" ]]; then
  CONFIGURED_NODE_BIN="$("$NODE_BIN" --input-type=module - "$INSTALL_DIR" "$ENV_FILE" <<'NODE'
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const installDir = process.argv[2];
const envPath = process.argv[3];
const { parseEnvSettings } = await import(pathToFileURL(path.join(installDir, 'scripts', 'read-env-file.mjs')).href);
const settings = parseEnvSettings(fs.readFileSync(envPath, 'utf8'), ['NODE_BIN']);
process.stdout.write(settings.NODE_BIN || '');
NODE
)"
  if [[ -n "$CONFIGURED_NODE_BIN" ]]; then
    NODE_BIN="$CONFIGURED_NODE_BIN"
    if [[ ! -x "$NODE_BIN" ]]; then
      echo "Error: NODE_BIN configured in $ENV_FILE is not executable: $NODE_BIN" >&2
      exit 1
    fi
    NODE_BIN_DIR="$(cd -P "$(dirname "$NODE_BIN")" && pwd)"
    PATH="$NODE_BIN_DIR:$PATH"
    export NODE_BIN PATH
    if ! check_node; then
      echo "Error: NODE_BIN configured in $ENV_FILE does not support built-in node:sqlite (Node >= 22.5 required)." >&2
      exit 1
    fi
  fi
fi

# Resolve npm after the final Node selection. npm's normal /usr/bin/env node
# shebang therefore resolves to the same executable used by the application.
if [[ "$NPM_BIN_OVERRIDE_SET" != "true" ]]; then
  NPM_BIN="$(command -v npm || true)"
fi
if [[ -z "$NPM_BIN" || ! -x "$NPM_BIN" ]]; then
  echo "Error: npm was not found in the selected Node.js environment." >&2
  echo "Ensure that Node installation provides npm, or set NPM_BIN explicitly." >&2
  exit 1
fi
export NPM_BIN

# 5. Enforce Node.js runtime contract (#689/#690) and install exact production dependencies (#692).
echo "==> Verifying Node.js runtime contract..."
"$NODE_BIN" "$INSTALL_DIR/scripts/check-node-runtime.mjs"

if [[ ! -f "$INSTALL_DIR/package-lock.json" ]]; then
  echo "Error: $INSTALL_DIR/package-lock.json is missing; refusing non-reproducible npm install." >&2
  exit 1
fi

echo "==> Installing production Node dependencies (npm ci --omit=dev)..."
"$NPM_BIN" --prefix "$INSTALL_DIR" ci --omit=dev

# A fresh system-wide tree is owned by root and shared read/execute-only with
# the service group. This is deliberately limited to a clone created by this
# invocation; pre-existing trees are never repaired or recursively rewritten.
if [[ "$SYSTEM_WIDE" == "true" && "$FRESH_SYSTEM_INSTALL" == "true" ]]; then
  SVC_USER="$CONFIG_SERVICE_USER"
  SVC_GROUP="$CONFIG_SERVICE_GROUP"
  "$INSTALL_DIR/scripts/secure-system-install-tree.sh" "$INSTALL_DIR" "$SVC_GROUP"
fi

# 6. Create or update .env without discarding operator-managed settings.
ENV_ARGS=(--file "$ENV_FILE")
if [[ ! -f "$ENV_FILE" ]]; then
  ENV_ARGS+=(--default "NODE_ENV=production" --default "PORT=3000" --default "HOST=127.0.0.1" --default "NODE_BIN=$NODE_BIN")
fi
if [[ "$SYSTEM_WIDE" == "true" ]]; then
  ENV_ARGS+=(--set "PORT=$PORT" --set "HOST=$HOST" --set "NODE_ENV=$NODE_ENV")
  if [[ "$NODE_BIN_OVERRIDE_SET" == "true" ]] || ! grep -Eq '^[[:space:]]*(export[[:space:]]+)?NODE_BIN[[:space:]]*=' "$ENV_FILE"; then
    ENV_ARGS+=(--set "NODE_BIN=$NODE_BIN")
  fi
else
  if [[ "$PORT_SET" == "true" ]]; then ENV_ARGS+=(--set "PORT=$PORT"); fi
  if [[ "$HOST_SET" == "true" ]]; then ENV_ARGS+=(--set "HOST=$HOST"); fi
  if [[ "$NODE_BIN_OVERRIDE_SET" == "true" ]] || ! grep -Eq '^[[:space:]]*(export[[:space:]]+)?NODE_BIN[[:space:]]*=' "$ENV_FILE"; then
    ENV_ARGS+=(--set "NODE_BIN=$NODE_BIN")
  fi
fi
if [[ "$DATA_DIR_SET" == "true" || "$SYSTEM_WIDE" == "true" ]]; then ENV_ARGS+=(--set "DATA_DIR=$DATA_DIR"); fi
ENV_ARGS+=(--generate-secret ENTRY_IDENTITY_SECRET --generate-secret ENTRY_INTERNAL_DISPATCH_SECRET)
echo "==> Updating $ENV_FILE..."
"$NODE_BIN" "$INSTALL_DIR/scripts/update-env-file.mjs" "${ENV_ARGS[@]}"

if [[ "$SYSTEM_WIDE" == "true" ]]; then
  SVC_USER="$CONFIG_SERVICE_USER"
  SVC_GROUP="$CONFIG_SERVICE_GROUP"
  # The service needs read access to the protected runtime environment file.
  chown "root:$SVC_GROUP" "$ENV_FILE"
  chmod 0640 "$ENV_FILE"
else
  # User-mode runtime files may contain secrets and are private to the operator.
  chmod 0600 "$ENV_FILE"
fi

# 7. Ensure scripts are executable and install/restart background service
chmod ug+x "$INSTALL_DIR/scripts/"*.sh

echo "==> Installing & starting background service..."
if [[ "$SYSTEM_WIDE" == "true" ]]; then
  "$INSTALL_DIR/scripts/install-service.sh" --system --data-dir "$DATA_DIR"
else
  if [[ "$OS_NAME" == "Darwin" && "$DATA_DIR_SET" == "true" ]]; then
    "$INSTALL_DIR/scripts/install-service.sh" --data-dir "$DATA_DIR"
  else
    "$INSTALL_DIR/scripts/install-service.sh"
  fi
fi

# 8. Verify server responds locally
echo "==> Waiting for Entry to come online..."
READY="false"
for _ in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16; do
  if command -v curl >/dev/null 2>&1; then
    if curl -fsS "http://127.0.0.1:${PORT}/readyz" >/dev/null 2>&1; then
      READY="true"
      break
    fi
  fi
  sleep 0.5
done

echo ""
if [[ "$READY" == "true" ]]; then
  echo "Entry is installed and running!"
else
  echo "Entry service was installed. (Check status below if it is still starting up.)"
fi

DISPLAY_HOST="localhost"
if [[ "$HOST" != "127.0.0.1" && "$HOST" != "0.0.0.0" ]]; then
  DISPLAY_HOST="$HOST"
fi

echo ""
echo "  Open in browser : http://${DISPLAY_HOST}:${PORT}"
echo "  Data folder     : ${DATA_DIR:-$INSTALL_DIR/src/data}"
echo "  First-run token : ${DATA_DIR:-$INSTALL_DIR/src/data}/.first-run-setup-token (if fresh install)"
echo "  Check status    : $INSTALL_DIR/scripts/start-entry.sh status"
echo "  Restart server  : $INSTALL_DIR/scripts/start-entry.sh restart"
echo "  Stop server     : $INSTALL_DIR/scripts/start-entry.sh stop"
echo "  Uninstall svc   : $INSTALL_DIR/scripts/install-service.sh --uninstall"
echo ""
