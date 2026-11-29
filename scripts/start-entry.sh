#!/usr/bin/env bash
# Launch Entry double-entry bookkeeping server on Linux or macOS.
# Designed for direct terminal use as well as systemd and launchd startup services.

set -euo pipefail

# Resolve repository root even when called via symlink or another working directory
SOURCE="${BASH_SOURCE[0]}"
while [[ -L "$SOURCE" ]]; do
  DIR="$(cd -P "$(dirname "$SOURCE")" && pwd)"
  SOURCE="$(readlink "$SOURCE")"
  [[ "$SOURCE" != /* ]] && SOURCE="$DIR/$SOURCE"
done
SCRIPT_DIR="$(cd -P "$(dirname "$SOURCE")" && pwd)"
REPO_DIR="$(cd -P "$SCRIPT_DIR/.." && pwd)"

# Ensure common binary paths are available under minimal systemd/launchd environments
# (needed for node, tesseract, pdftotext, pdftoppm, and swiftc)
EXTRA_PATHS=(
  "/opt/homebrew/bin"
  "/opt/homebrew/sbin"
  "/usr/local/bin"
  "/usr/local/sbin"
  "$HOME/.volta/bin"
  "$HOME/.asdf/shims"
  "$HOME/.fnm/current/bin"
  "$HOME/.local/bin"
)
for p in "${EXTRA_PATHS[@]}"; do
  if [[ -d "$p" ]] && [[ ":$PATH:" != *":$p:"* ]]; then
    export PATH="$p:$PATH"
  fi
done

# Support nvm installations when launched non-interactively
if ! command -v node >/dev/null 2>&1 && [[ -d "$HOME/.nvm/versions/node" ]]; then
  NVM_LATEST="$(ls -1d "$HOME/.nvm/versions/node"/v* 2>/dev/null | sort -V | tail -n 1 || true)"
  if [[ -n "$NVM_LATEST" && -x "$NVM_LATEST/bin/node" ]]; then
    export PATH="$NVM_LATEST/bin:$PATH"
  fi
fi

# Load optional environment file (.env in repo root or custom ENTRY_ENV_FILE)
ENV_FILE="${ENTRY_ENV_FILE:-$REPO_DIR/.env}"
if [[ -f "$ENV_FILE" ]]; then
  set -a
  # shellcheck disable=SC1090
  source "$ENV_FILE"
  set +a
fi

# Allow explicit NODE_BIN override, otherwise resolve from PATH
NODE_BIN="${NODE_BIN:-$(command -v node || true)}"
if [[ -z "$NODE_BIN" || ! -x "$NODE_BIN" ]]; then
  echo "Error: Node.js (>= 22.5) not found in PATH." >&2
  echo "Install Node.js or set NODE_BIN=/path/to/node in $ENV_FILE." >&2
  exit 1
fi

# Verify Node.js supports built-in node:sqlite (>= 22.5)
if ! "$NODE_BIN" -e "import('node:sqlite').catch(() => process.exit(1))" >/dev/null 2>&1; then
  NODE_VER="$("$NODE_BIN" -v 2>/dev/null || echo 'unknown')"
  echo "Error: Node.js $NODE_VER at $NODE_BIN does not support built-in node:sqlite (Node >= 22.5 required)." >&2
  exit 1
fi

if [[ ! -d "$REPO_DIR/node_modules" ]]; then
  echo "Error: Dependencies not installed in $REPO_DIR/node_modules." >&2
  echo "Run: npm --prefix \"$REPO_DIR\" install" >&2
  exit 1
fi

export NODE_ENV="${NODE_ENV:-production}"
export PORT="${PORT:-3000}"

# Ensure data and attachments directories exist before startup
DB_TARGET="${DB_PATH:-$REPO_DIR/data/ledger.db}"
if [[ "$DB_TARGET" != ":memory:" ]]; then
  mkdir -p "$(dirname "$DB_TARGET")"
fi
if [[ -n "${ATTACHMENTS_DIR:-}" ]]; then
  mkdir -p "$ATTACHMENTS_DIR"
fi

cd "$REPO_DIR"
# Replace shell with Node so systemd/launchd SIGTERM reaches Node directly
exec "$NODE_BIN" "$REPO_DIR/src/index.js"
