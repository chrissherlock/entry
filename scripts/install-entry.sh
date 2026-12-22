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
DATA_DIR=""
SYSTEM_WIDE="false"
INSTALL_OCR="true"
PORT_SET="false"
HOST_SET="false"
DATA_DIR_SET="false"
DIR_SET="false"
FRESH_SYSTEM_INSTALL="false"
DATA_DIR_RESOLVED="false"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --dir) INSTALL_DIR="$2"; DIR_SET="true"; shift 2 ;;
    --port) PORT="$2"; PORT_SET="true"; shift 2 ;;
    --host) HOST="$2"; HOST_SET="true"; shift 2 ;;
    --lan) HOST="0.0.0.0"; HOST_SET="true"; shift ;;
    --data-dir) DATA_DIR="$2"; DATA_DIR_SET="true"; shift 2 ;;
    --repo) REPO_URL="$2"; shift 2 ;;
    --system) SYSTEM_WIDE="true"; shift ;;
    --no-ocr) INSTALL_OCR="false"; shift ;;
    -h|--help)
      sed -n '2,18p' "$0" | sed 's/^# \{0,1\}//'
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
if [[ "$SYSTEM_WIDE" == "true" && "$CONFIG_PRESENT" != "true" ]]; then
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
  bin="$(command -v node || true)"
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

NODE_BIN="$(command -v node)"

# Load the persistent system-wide deployment configuration before any update
# can mutate the existing checkout. Its installation root and service identity
# remain authoritative unless a deliberate, validated override is supplied.
if [[ "$SYSTEM_WIDE" == "true" && ( -e "$DEPLOYMENT_CONFIG" || -L "$DEPLOYMENT_CONFIG" ) ]]; then
  CONFIG_READER="$INSTALL_DIR/scripts/read-deployment-config.mjs"
  if [[ ! -f "$CONFIG_READER" ]]; then CONFIG_READER="$INSTALLER_DIR/read-deployment-config.mjs"; fi
  if [[ ! -f "$CONFIG_READER" ]]; then
    echo "Error: deployment config exists but the shared reader is unavailable; refusing update." >&2
    exit 1
  fi
  CONFIG_JSON="$("$NODE_BIN" "$CONFIG_READER" --file "$DEPLOYMENT_CONFIG" --require-root-owner)" || {
    echo "Error: existing deployment configuration is invalid; refusing update." >&2
    exit 1
  }
  CONFIG_ROOT="$(printf '%s' "$CONFIG_JSON" | "$NODE_BIN" -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(JSON.parse(s).installation.root))')"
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
  if ! id "$CONFIG_SERVICE_USER" >/dev/null 2>&1 || ! getent group "$CONFIG_SERVICE_GROUP" >/dev/null 2>&1; then
    echo "Error: configured service user/group do not exist; refusing update." >&2
    exit 1
  fi
  if [[ "$DATA_DIR_SET" != "true" ]]; then
    DATA_DIR="$(printf '%s' "$CONFIG_JSON" | "$NODE_BIN" -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(JSON.parse(s).storage.dataDirectory))')"
  fi
  ENV_FILE="$(printf '%s' "$CONFIG_JSON" | "$NODE_BIN" -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(JSON.parse(s).storage.environmentFile))')"
  if [[ "$HOST_SET" != "true" ]]; then
    HOST="$(printf '%s' "$CONFIG_JSON" | "$NODE_BIN" -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(JSON.parse(s).runtime.host))')"
  fi
  if [[ "$PORT_SET" != "true" ]]; then
    PORT="$(printf '%s' "$CONFIG_JSON" | "$NODE_BIN" -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(String(JSON.parse(s).runtime.port)))')"
  fi
  CONFIG_PRESENT="true"
fi
